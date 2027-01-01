import { GITHUB_TOKEN_CREDENTIAL_KEY as TOKEN_CREDENTIAL_KEY, githubPicturePersonRequired, materializeGithubCredential } from './credentialMaterialization.js';
import type {
  ConnectedAccountHealthResult as PluginConnectedAccountHealthResult,
  ConnectedAccountRuntime as PluginConnectedAccountRuntime,
  ConnectedAccountMaterialization,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { resolveGhNativeToken } from '@happier-dev/plugin-sdk/exec';
import { PluginError } from '@happier-dev/plugin-sdk';
import {
  GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
  tryReadGitHubChannelRepositoryCredentialSelectionV1,
} from '@happier-dev/plugin-sdk/protocol';
import { GITHUB_API_ORIGIN, GITHUB_UPLOADS_ORIGIN } from '../observations/githubProviderContracts.js';

import { refreshGithubCopilotCredential } from './copilot.js';
import { confirmGithubIdentity, diagnostic, githubPortableAuthentication } from './authentication.js';

type GithubConnectedAccountReadContext = Parameters<PluginConnectedAccountRuntime['status']>[0];

const materializeGithubAppCredential: PluginConnectedAccountRuntime['materialize'] = async (request, context, options): Promise<ConnectedAccountMaterialization> => {
  if (request.kind === 'httpHeaders' && request.origin === GITHUB_UPLOADS_ORIGIN) throw githubPicturePersonRequired();
  if (request.kind !== 'httpHeaders' || request.origin !== GITHUB_API_ORIGIN) {
    throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope', message: 'GitHub App credentials require the GitHub API origin.' });
  }
  if (!request.headerNames.some(name => name.toLowerCase() === 'authorization')) return { kind: 'httpHeaders', headers: {} };
  const { openGitHubChannelRepositoryCredential, values } = context.configuration;
  if (!openGitHubChannelRepositoryCredential) {
    throw new PluginError({ code: 'publisher_unavailable', message: 'GitHub App credentials require the Channel owner’s daemon.' });
  }
  const selection = tryReadGitHubChannelRepositoryCredentialSelectionV1(values);
  if (!selection) {
    throw new PluginError({ code: 'github_app_selection_invalid', message: 'The GitHub App installation and repository must be selected again.' });
  }
  const signal = options?.signal ?? context.signal;
  const result = await openGitHubChannelRepositoryCredential(selection, signal);
  if (!result.ok) throw new PluginError({ code: result.code, message: result.code === 'github_account_access_required'
    ? 'Connect a GitHub account that can read this repository.' : 'GitHub App credential issuance was refused.' });
  const { token, expiresAtMs, githubInstallationId, botLogin } = result.credential;
  return {
    kind: 'httpHeaders', headers: { Authorization: `Bearer ${token}` }, expiresAt: expiresAtMs,
    facts: { githubInstallationId, githubRepositoryId: String(selection.repositoryId), githubBotLogin: botLogin },
  };
};

async function readHealth(
  context: GithubConnectedAccountReadContext,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<PluginConnectedAccountHealthResult> {
  if (context.configuration?.target.modeId === GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID) {
    const selection = tryReadGitHubChannelRepositoryCredentialSelectionV1(context.configuration.values);
    return selection ? { status: 'connected' } : { status: 'reconnectRequired', diagnostic: diagnostic(
      'github_app_selection_invalid', 'The GitHub App installation and repository must be selected again.',
    ) };
  }
  const token = (await context.credentials.get(TOKEN_CREDENTIAL_KEY, options))?.trim() ?? '';
  if (!token) {
    return {
      status: 'unavailable',
      diagnostic: diagnostic(
        'github_credentials_unavailable',
        'GitHub credentials are unavailable; reconnect the account.',
      ),
    };
  }
  const identity = await confirmGithubIdentity(token, context, options);
  if (identity.status === 'rejected') {
    return {
      status: 'reconnectRequired',
      diagnostic: identity.diagnostic,
    };
  }
  if (identity.status === 'unavailable') {
    return {
      status: 'unavailable',
      diagnostic: identity.diagnostic,
    };
  }
  if (identity.status !== 'confirmed') {
    return {
      status: 'unavailable',
      diagnostic: diagnostic(
        'github_identity_unavailable',
        'GitHub account identity could not be confirmed.',
      ),
    };
  }
  const [credentialKind, storedExpiry] = await Promise.all([
    context.credentials.get('credentialKind', options),
    context.credentials.get('expiresAtMs', options),
  ]);
  const expiresAt = storedExpiry ? Number(storedExpiry) : undefined;
  return {
    status: 'connected',
    credentialKind: credentialKind === 'oauth' ? 'oauth' : 'token',
    ...(expiresAt !== undefined && Number.isFinite(expiresAt) ? { expiresAt } : {}),
    providerIdentity: {
      accountId: identity.providerAccountId,
      ...(identity.email ? { email: identity.email } : {}),
    },
    displayName: identity.displayName,
    scopes: identity.scopes,
  };
}


const githubConnectedAccountRuntimeDefinition: PluginConnectedAccountRuntime = {
  authentication: {
    modes: {
      ...githubPortableAuthentication.modes,
      'native-import': {
        kind: 'manual',
        async complete(input, context, options) {
          if (input.fields.source !== 'native') {
            return { status: 'rejected', diagnostic: diagnostic(
              'github_import_source_unsupported', 'The GitHub import source is unsupported.',
            ) };
          }
          const signal = options?.signal ?? context.signal;
          const native = await resolveGhNativeToken({ signal });
          if (!native.ok) {
            return { status: 'unavailable', diagnostic: diagnostic(
              'github_import_credentials_unavailable',
              'GitHub CLI credentials are unavailable. Install gh and sign in with gh auth login on this machine.',
            ) };
          }
          const identity = await confirmGithubIdentity(native.token, context, options);
          if (identity.status !== 'confirmed') return identity;
          await context.attemptCredentials.set(TOKEN_CREDENTIAL_KEY, native.token, options);
          return {
            status: 'connected',
            credentialKind: 'token',
            providerIdentity: {
              accountId: identity.providerAccountId,
              ...(identity.email ? { email: identity.email } : {}),
            },
            displayName: identity.displayName,
            scopes: identity.scopes,
          };
        },
      },
    },
  },
  async refresh(context, options) {
    if (context.configuration?.target.modeId === GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID) return readHealth(context, options);
    return await refreshGithubCopilotCredential(context, options) ?? readHealth(context, options);
  },
  async revoke() {
    return { status: 'remoteUnsupported' };
  },
  async status(context, options) {
    return readHealth(context, options);
  },
  materialize(request, context, options) {
    return context.configuration?.target.modeId === GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID
      ? materializeGithubAppCredential(request, context, options)
      : materializeGithubCredential(request, context, options);
  },
  async materializeNative(request, context, options): Promise<ConnectedAccountMaterialization> {
    if (request.kind !== 'httpHeaders') throw new PluginError({
      code: 'plugin_connected_account_binding_out_of_scope',
      message: 'Native GitHub credentials require an authorized HTTPS header request',
    });
    if (!request.headerNames.includes('authorization')) return { kind: 'httpHeaders', headers: {} };
    const originHostname = new URL(request.origin).host;
    const hostname = originHostname === 'api.github.com' ? 'github.com' : originHostname;
    const native = await resolveGhNativeToken({
      hostname,
      signal: options?.signal ?? context.signal,
    });
    if (!native.ok) throw new PluginError({
      code: 'plugin_connected_account_native_unavailable',
      message: 'Sign in with gh CLI',
      remediation: { kind: 'openUrl', url: 'https://cli.github.com/manual/gh_auth_login' },
    });
    return { kind: 'httpHeaders', headers: { Authorization: `Bearer ${native.token}` } };
  },
};

export const githubConnectedAccountRuntime = Object.freeze(
  githubConnectedAccountRuntimeDefinition,
);
