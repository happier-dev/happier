import { xaiDiagnostic as diagnostic } from './failures.js';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { XaiCredential } from './credential.js';
import { readGrokNativeCredential } from './nativeCredentials.js';
import { GROK_AUTH_PROVIDER_FILE } from './service.js';
import { createXaiPortableConnectedAccountRuntime, saveCredential } from './portableRuntime.js';
export { XAI_CREDENTIAL_KEY, XAI_DEVICE_SCOPES } from './portableRuntime.js';

// Grok runs this through `sh -c` or `cmd /C`, again whenever xAI rejects the token.
// PowerShell reads the path itself, so no character in it has a meaning for cmd.
const AUTH_PROVIDER_COMMAND = process.platform === 'win32'
  ? `powershell -NoProfile -NonInteractive -Command [Console]::Out.Write([IO.File]::ReadAllText((Join-Path $env:GROK_HOME '${GROK_AUTH_PROVIDER_FILE}')))`
  : `cat "$GROK_HOME/${GROK_AUTH_PROVIDER_FILE}"`;

/** Daemon composition adds Machine-local import to the app-runnable modes. */
export function createXaiConnectedAccountRuntime(): ConnectedAccountRuntime {
  const portable = createXaiPortableConnectedAccountRuntime({ authProviderCommand: AUTH_PROVIDER_COMMAND });
  return {
    ...portable,
    authentication: { modes: {
      ...portable.authentication.modes,
      'native-import': { kind: 'manual', async complete(input, context, options) {
        if (input.fields.source !== 'native') return { status: 'rejected', diagnostic: diagnostic('xai_native_source_required') };
        const signal = options?.signal ?? context.signal;
        let credential: XaiCredential;
        try {
          credential = await readGrokNativeCredential({ signal });
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
            return { status: 'unavailable', diagnostic: diagnostic('xai_native_file_unavailable') };
          }
          return { status: 'rejected', diagnostic: diagnostic('xai_native_schema_unsupported') };
        }
        return saveCredential(credential, context);
      } },
    } },
  };
}
export const xaiConnectedAccountRuntime = createXaiConnectedAccountRuntime();
