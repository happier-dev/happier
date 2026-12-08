import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';

export function createPluginWebhookDaemonPost(
  credentials: Pick<StoredCredentials, 'token'>,
  serverHttpBaseUrl?: string,
) {
  return async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
    const publisherHeader = await createDefaultPluginInstallationPublisherHeader({ method: 'POST', path, body });
    if (!publisherHeader) throw new Error('plugin_webhook_machine_proof_unavailable');
    signal?.throwIfAborted();
    const response = await axios.post(`${serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}${path}`, body, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${credentials.token}`,
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader,
      },
      timeout: configuration.sessionControlHttpTimeoutMs,
      validateStatus: (status) => status >= 200 && status < 300,
      ...(signal ? { signal } : {}),
    });
    return response.data;
  };
}
