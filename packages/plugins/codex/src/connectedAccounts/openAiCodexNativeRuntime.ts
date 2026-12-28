import type { ConnectedAccountAuthenticationContext, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { createConnectedServiceProfileImport } from '@happier-dev/plugin-sdk/fs';
import { CodexNativeImportError, readCodexMaterializedAuthCredentials, readCodexNativeAuthCredentials } from '../agent/cli/auth/nativeImport.js';
import { CODEX_CONNECTED_SERVICE_HOME_DIRECTORY_NAME } from '../agent/nativeHome.js';
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from './service.js';
import {
  codexConnectedAccountResult,
  openAiCodexConnectedAccountRuntime as portableRuntime,
  writeCodexConnectedAccountTokens,
} from './openAiCodexRuntime.js';

const profiles = createConnectedServiceProfileImport({
  serviceId: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.localId,
  agentId: 'codex',
  homeDirectoryName: CODEX_CONNECTED_SERVICE_HOME_DIRECTORY_NAME,
  credentialFile: 'auth.json',
});

async function importCredentials(
  context: ConnectedAccountAuthenticationContext,
  signal: AbortSignal,
  read: () => ReturnType<typeof readCodexNativeAuthCredentials>,
) {
  let native: Awaited<ReturnType<typeof readCodexNativeAuthCredentials>>;
  try {
    native = await read();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof CodexNativeImportError && error.code === 'reauthorization_required') {
      return { status: 'rejected' as const, diagnostic: {
        code: 'openai_codex_import_reauthorization_required', severity: 'error' as const,
        message: 'Sign in to Codex again before importing.',
      } };
    }
    return { status: 'unavailable' as const, diagnostic: {
      code: 'openai_codex_import_credentials_unavailable', severity: 'error' as const,
      message: 'Codex native credentials are unavailable.',
    } };
  }
  const tokens = {
    accessToken: native.accessToken, refreshToken: native.refreshToken, idToken: native.idToken,
    providerAccountId: native.accountId, expiresAtMs: native.expiresAt,
  };
  await writeCodexConnectedAccountTokens(context.attemptCredentials, tokens, { signal });
  return codexConnectedAccountResult(tokens);
}

async function importSelectedProfile(context: ConnectedAccountAuthenticationContext, signal: AbortSignal) {
  const file = await profiles.selectedCredentialFile(context.configuration.values, signal);
  if (!file) return { status: 'rejected' as const, diagnostic: {
    code: 'openai_codex_import_profile_unavailable', severity: 'error' as const,
    message: 'The selected Happier Codex profile is unavailable on this computer.',
  } };
  return importCredentials(context, signal, () => readCodexMaterializedAuthCredentials(file, signal));
}

/** Native credential import is available only in the daemon entry graph. */
export const openAiCodexConnectedAccountRuntime: ConnectedAccountRuntime = {
  ...portableRuntime,
  authentication: {
    modes: {
      ...portableRuntime.authentication.modes,
      'native-import': {
        kind: 'manual',
        async complete(input, context, options) {
          const signal = options?.signal ?? context.signal;
          if (input.fields.source === 'native') {
            return importCredentials(context, signal, () => readCodexNativeAuthCredentials({ signal }));
          }
          if (input.fields.source === 'happier-profile') {
            if (context.attempt.kind === 'reconnect') return importSelectedProfile(context, signal);
            const field = await profiles.selectionField(signal, async (file, signal) => {
              try {
                await readCodexMaterializedAuthCredentials(file, signal);
                return true;
              } catch (error) {
                signal.throwIfAborted();
                if (error instanceof CodexNativeImportError) return false;
                throw error;
              }
            });
            if (field) return { status: 'configurationRequired', fields: [field] };
            return { status: 'unavailable', diagnostic: {
              code: 'openai_codex_import_profiles_unavailable', severity: 'error',
              message: 'No Happier Codex profiles were found on this computer.',
            } };
          }
          return { status: 'rejected', diagnostic: {
            code: 'openai_codex_import_source_unsupported', severity: 'error',
            message: 'The Codex import source is unsupported.',
          } };
        },
        async reconcile(context, options) {
          return importSelectedProfile(context, options?.signal ?? context.signal);
        },
      },
    },
  },
};
