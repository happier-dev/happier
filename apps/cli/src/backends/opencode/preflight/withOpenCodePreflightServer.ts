import { remainingCatalogProbeMs, withCatalogProbeLifecycle } from '@/capabilities/probes/catalogProbeLifecycle';
import type { PreflightSessionControlsProbeParams } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';
import { MessageBuffer } from '@/ui/ink/messageBuffer';

import { createOpenCodeServerRuntimeClient, type OpenCodeServerRuntimeClient } from '../server/client';
import { startManagedOpenCodeServer } from '../server/openCodeManagedServer';
import { resolveOpenCodeManagedServerCredentialChildEnv } from '../server/openCodeManagedServerCredential';

export async function withOpenCodePreflightServer<T>(
  params: PreflightSessionControlsProbeParams,
  inspect: (client: OpenCodeServerRuntimeClient) => Promise<T>,
): Promise<T> {
  const processEnv = params.processEnv ?? process.env;
  let server: Awaited<ReturnType<typeof startManagedOpenCodeServer>> | undefined;
  let client: OpenCodeServerRuntimeClient | undefined;
  const cleanup = async () => {
    try {
      await client?.dispose();
    } finally {
      await server?.close();
    }
  };
  return await withCatalogProbeLifecycle(params, async (lifecycle) => {
    // The short-lived server reads native catalogs without creating a Happier session.
    server = await startManagedOpenCodeServer({
      env: processEnv, cwd: params.cwd, timeoutMs: remainingCatalogProbeMs(lifecycle),
      signal: lifecycle.signal, onCleanup: params.onNativeCleanup,
    });
    if (lifecycle.signal.aborted) {
      await server.close();
      lifecycle.signal.throwIfAborted();
    }
    client = await createOpenCodeServerRuntimeClient({
      directory: params.cwd,
      baseUrlOverride: server.baseUrl,
      messageBuffer: new MessageBuffer(),
      env: {
        ...processEnv,
        ...(server.authPassword ? resolveOpenCodeManagedServerCredentialChildEnv({
          username: 'opencode', password: server.authPassword,
        }) : {}),
        HAPPIER_OPENCODE_SERVER_HTTP_TIMEOUT_MS: String(remainingCatalogProbeMs(lifecycle)),
      },
    });
    params.onNativeCleanup?.(cleanup);
    if (lifecycle.signal.aborted) {
      await client.dispose();
      lifecycle.signal.throwIfAborted();
    }
    return await inspect(client);
  }, cleanup);
}
