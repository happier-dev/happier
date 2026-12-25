import type { usePluginHostApi } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';

type WebhookHostApi = Pick<ReturnType<typeof usePluginHostApi>, 'executeAction'>;
type ConnectionWebhook = Readonly<{ webhookEndpointId: string; revision: number; publicUrl: string; revokedAt?: number }>;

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
 * `false` means that the address is still on; the connection is deleted either way.
 */
export async function releaseConnectionWebhook(
  hostApi: WebhookHostApi,
  endpoint: ConnectionWebhook | 'none' | 'unknown',
): Promise<boolean> {
  if (endpoint === 'none') return true;
  if (endpoint === 'unknown') return false;
  if (endpoint.revokedAt !== undefined) return true;
  const { webhookEndpointId } = endpoint;
  try {
    const revoked = await hostApi.executeAction('plugin.webhook.endpoint.revoke', {
      webhookEndpointId, expectedRevision: endpoint.revision,
      idempotencyKey: `connection-deleted:${webhookEndpointId}:${endpoint.revision}`, onlyIfUnused: true,
    });
    return !isPluginActionApprovalRequestCreated(revoked);
  } catch {
    return false;
  }
}
