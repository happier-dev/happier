import type { usePluginHostApi } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';

/**
 * Turns off the Home's address of a connection the person just deleted, unless a trigger still receives through it.
 * `false` means that the address is still on; the connection is deleted either way.
 */
export async function releaseConnectionWebhook(
  hostApi: Pick<ReturnType<typeof usePluginHostApi>, 'executeAction'>,
  webhookEndpointId: string | undefined,
): Promise<boolean> {
  if (webhookEndpointId === undefined) return true;
  try {
    const endpoint = await hostApi.executeAction('plugin.webhook.endpoint.read', { webhookEndpointId });
    if (isPluginActionApprovalRequestCreated(endpoint)) return false;
    if (endpoint.revokedAt !== undefined) return true;
    const revoked = await hostApi.executeAction('plugin.webhook.endpoint.revoke', {
      webhookEndpointId, expectedRevision: endpoint.revision,
      idempotencyKey: `connection-deleted:${webhookEndpointId}:${endpoint.revision}`, onlyIfUnused: true,
    });
    return !isPluginActionApprovalRequestCreated(revoked);
  } catch {
    return false;
  }
}
