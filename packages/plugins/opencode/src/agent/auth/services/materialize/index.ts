import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';

import { OPENCODE_CONNECTED_SERVICE_SELECTION_IDENTITY_ENV } from '../../../runtime/server/managedServerState.js';
import type { OpenCodeConfigPart } from '../../../runtime/server/opencodeConfigContent.js';
import {
  ensureOpenCodeRequestAuthPluginAssets,
  buildOpenCodeV2ConnectedAuthConfigPart,
  OPEN_CODE_REQUEST_AUTH_CAPABILITY_PATH_ENV,
  readOpenCodeRequestAuthMaterialization,
  retireCompetingOpenCodeAuthAssets,
  resolveOpenCodeConnectedConfigHomeDir,
  type OpenCodeRequestAuthMaterialization,
  type OpenCodeRequestAuthProvider,
  type OpenCodeRequestAuthPurposeMap,
} from '../requestAuth/index.js';
import { buildOpenCodeRequestAuthMarker } from '../requestAuth/source.js';
import { OPEN_CODE_NATIVE_PROVIDERS, OPEN_CODE_REQUEST_AUTH_PROVIDERS, type OpenCodeNativeProvider } from '../purposes.js';
import { buildOpenCodeNativeAccountConfigPart, type OpenCodeNativeAccountConfigOptions } from '../requestAuth/assets.js';

export type OpenCodeAuthMaterializationInput = Readonly<{
  connectedAccountMaterializationAuthority?: 'qualified';
  materializationId?: string | null;
  requestAuth?: unknown;
}>;

export type OpenCodeAuthEnvironmentInput = OpenCodeAuthMaterializationInput & Readonly<{
  rootDir?: string | null;
}>;

type MaterializedAuth = Readonly<{
  auth: Readonly<Record<string, unknown>>;
  requestAuthProviders: readonly OpenCodeRequestAuthProvider[];
}>;

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readProjectedRequestAuth(
  input: OpenCodeAuthMaterializationInput,
): OpenCodeRequestAuthMaterialization | null {
  if (
    input.requestAuth !== null
    && input.requestAuth !== undefined
    && input.connectedAccountMaterializationAuthority !== 'qualified'
  ) {
    throw new Error('OpenCode request-auth materialization requires qualified authority');
  }
  const projected = readOpenCodeRequestAuthMaterialization(input.requestAuth);
  if (input.requestAuth !== null && input.requestAuth !== undefined && !projected) {
    throw new Error(
      'OpenCode request-auth materialization requires the exact declared openai purpose or anthropic purpose and child capability',
    );
  }
  return projected;
}

function materializeAuth(requestAuth: OpenCodeRequestAuthMaterialization | null): MaterializedAuth {
  const requestAuthProviders = OPEN_CODE_REQUEST_AUTH_PROVIDERS.filter(provider => requestAuth?.targetsByProvider[provider]);
  const auth = Object.fromEntries(requestAuthProviders.map(provider => [
    provider,
    { type: 'api', key: buildOpenCodeRequestAuthMarker(provider) },
  ]));
  return Object.freeze({ auth: Object.freeze(auth), requestAuthProviders: Object.freeze(requestAuthProviders) });
}

function readAuthContentRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || value === undefined || value === '') return Object.freeze({});
  if (typeof value !== 'string') {
    throw new Error('OpenCode qualified auth materialization requires string OPENCODE_AUTH_CONTENT');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('OpenCode qualified auth materialization received malformed OPENCODE_AUTH_CONTENT');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OpenCode qualified auth materialization received malformed OPENCODE_AUTH_CONTENT');
  }
  return parsed as Readonly<Record<string, unknown>>;
}

function hasExactRequestAuthMarker(
  auth: Readonly<Record<string, unknown>>,
  provider: OpenCodeRequestAuthProvider,
): boolean {
  const entry = auth[provider];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const candidate = entry as Readonly<Record<string, unknown>>;
  return candidate.type === 'api'
    && candidate.key === buildOpenCodeRequestAuthMarker(provider);
}

export type OpenCodeNativeAccountCredential = OpenCodeNativeAccountConfigOptions & Readonly<{
  account: ConnectedAccountRef;
}>;

export function buildOpenCodeQualifiedAuthContent(input: Readonly<{
  baseAuthContent?: unknown;
  directAccountCredentials?: Readonly<Partial<Record<OpenCodeNativeProvider, OpenCodeNativeAccountCredential>>>;
  requiredRequestAuthProviders?: readonly OpenCodeRequestAuthProvider[];
}>) {
  const base = readAuthContentRecord(input.baseAuthContent);
  const auth: Record<string, unknown> = {};
  const nativeAccountsByProvider: Partial<Record<OpenCodeNativeProvider, ConnectedAccountRef>> = {};
  for (const provider of OPEN_CODE_REQUEST_AUTH_PROVIDERS) {
    if (hasExactRequestAuthMarker(base, provider)) {
      auth[provider] = {
        type: 'api',
        key: buildOpenCodeRequestAuthMarker(provider),
      };
    }
  }
  for (const provider of input.requiredRequestAuthProviders ?? []) {
    if (!hasExactRequestAuthMarker(base, provider)) {
      throw new Error(`OpenCode qualified auth materialization is missing the ${provider} request-auth marker`);
    }
  }
  for (const provider of OPEN_CODE_NATIVE_PROVIDERS) {
    const credential = input.directAccountCredentials?.[provider];
    if (!credential) continue;
    nativeAccountsByProvider[provider] = credential.account;
    const { key } = credential;
    if (!key?.trim()) continue;
    // Native Copilot owns its inference-token exchange. Its refresh slot holds
    // the GitHub token, not a vendor OAuth refresh secret (V1 and V2 loaders).
    auth[provider] = provider === 'github-copilot'
      ? { type: 'oauth', refresh: key, access: '', expires: 0 }
      : { type: 'api', key };
  }
  const enabledProviders = OPEN_CODE_NATIVE_PROVIDERS.filter(provider =>
    auth[provider] || input.directAccountCredentials?.[provider]);
  const { env, configPart: nativeConfigPart } = buildOpenCodeNativeAccountConfigPart(input.directAccountCredentials ?? {});
  return Object.freeze({ authContent: JSON.stringify(auth),
    env,
    configPart: enabledProviders.length > 0
      ? { ...nativeConfigPart, enabled_providers: enabledProviders }
      : nativeConfigPart,
    nativeAccountsByProvider: Object.freeze(nativeAccountsByProvider) });
}

export function buildOpenCodeAuthContent(input: OpenCodeAuthMaterializationInput): string {
  return JSON.stringify(materializeAuth(readProjectedRequestAuth(input)).auth);
}

export async function materializeOpenCodeAuthEnvironment(
  input: OpenCodeAuthEnvironmentInput,
): Promise<Readonly<{ env: Readonly<Record<string, string>>; configPart?: OpenCodeConfigPart }>> {
  const projectedRequestAuth = readProjectedRequestAuth(input);
  const materialized = materializeAuth(projectedRequestAuth);
  const env: Record<string, string> = {
    OPENCODE_AUTH_CONTENT: JSON.stringify(materialized.auth),
  };
  const requiresIsolatedRoot = input.connectedAccountMaterializationAuthority !== undefined
    || Object.keys(materialized.auth).length > 0;
  if (!requiresIsolatedRoot) return { env };

  const rootDir = readString(input.rootDir);
  if (!rootDir) throw new Error('OpenCode connected-service materialization requires a rootDir');
  const materializationIdentity = readString(input.materializationId);
  if (!materializationIdentity) {
    throw new Error('OpenCode connected-service materialization requires the host materialization identity');
  }
  const configHome = resolveOpenCodeConnectedConfigHomeDir(rootDir);
  await retireCompetingOpenCodeAuthAssets(rootDir, configHome);
  env.XDG_CONFIG_HOME = configHome;
  const configPart = buildOpenCodeV2ConnectedAuthConfigPart({
    configHome,
    requestAuthProviders: materialized.requestAuthProviders,
  });
  env[OPENCODE_CONNECTED_SERVICE_SELECTION_IDENTITY_ENV] = materializationIdentity;
  // The materialized OpenCode auth file is the only native-key authority for a connected launch.
  env.OPENAI_API_KEY = '';
  env.ANTHROPIC_API_KEY = '';

  if (projectedRequestAuth) {
    const purposes: {
      -readonly [K in OpenCodeRequestAuthProvider]?: NonNullable<OpenCodeRequestAuthPurposeMap[K]>;
    } = {};
    for (const provider of materialized.requestAuthProviders) {
      const purpose = projectedRequestAuth.purposesByProvider[provider];
      if (!purpose) {
        throw new Error(`OpenCode request-auth materialization requires the exact declared ${provider} purpose`);
      }
      purposes[provider] = purpose;
    }
    await ensureOpenCodeRequestAuthPluginAssets(configHome, purposes);
    env[OPEN_CODE_REQUEST_AUTH_CAPABILITY_PATH_ENV] = projectedRequestAuth.capabilityPath;
  }

  return { env, configPart };
}
