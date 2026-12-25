import type { usePluginHostApi } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';

type WebhookHostApi = Pick<ReturnType<typeof usePluginHostApi>, 'executeAction'>;
type ConnectionWebhook = PluginActionResultById['plugin.webhook.endpoint.read'];

/** The Home's address of a connection, read before its deletion so that the app behind it can be told which one to forget. */
export async function readConnectionWebhook(
  hostApi: WebhookHostApi,
  webhookEndpointId: string | undefined,
): Promise<ConnectionWebhook | 'none' | 'unknown'> {
  if (webhookEndpointId === undefined) return 'none';
  try {
    const endpoint = await hostApi.executeAction('plugin.webhook.endpoint.read', { webhookEndpointId });
    return isPluginActionApprovalRequestCreated(endpoint) ? 'unknown' : endpoint;
  } catch {
    return 'unknown';
  }
}

/**
 * Turns off the Home's address of a connection the person just deleted, unless a trigger still receives through it.
 * `leftOn` means that the address is still on; the connection is deleted either way.
 */
export async function releaseConnectionWebhook(
  hostApi: WebhookHostApi,
  endpoint: ConnectionWebhook | 'none' | 'unknown',
): Promise<'off' | 'inUse' | 'leftOn'> {
  if (endpoint === 'none') return 'off';
  if (endpoint === 'unknown') return 'leftOn';
  if (endpoint.revokedAt !== undefined) return 'off';
  const { webhookEndpointId } = endpoint;
  try {
    const revoked = await hostApi.executeAction('plugin.webhook.endpoint.revoke', {
      webhookEndpointId, expectedRevision: endpoint.revision,
      idempotencyKey: `connection-deleted:${webhookEndpointId}:${endpoint.revision}`, onlyIfUnused: true,
    });
    if (isPluginActionApprovalRequestCreated(revoked)) return 'leftOn';
    return revoked.kind === 'inUse' ? 'inUse' : 'off';
  } catch {
    return 'leftOn';
  }
}
