
/** Action identity leaf: schema modules and the registry share these constants. */
export const PLUGIN_WEBHOOK_ENDPOINT_READ_ACTION_ID_V1 = 'plugin.webhook.endpoint.read' as const;
export const PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1 = 'plugin.webhook.status.read' as const;
export const PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1 = 'plugin.webhook.endpoint.credential.private.write' as const;

export const PLUGIN_WEBHOOK_ACTION_IDS_V1 = Object.freeze([
  'plugin.webhook.endpoint.ensure',
  PLUGIN_WEBHOOK_ENDPOINT_READ_ACTION_ID_V1,
  'plugin.webhook.endpoint.revoke',
  'plugin.webhook.endpoint.retarget',
  'plugin.webhook.endpoint.routingPolicy.update',
  'plugin.webhook.endpoint.checkCorrespondence',
  'plugin.webhook.endpoint.convergeTarget',
  'plugin.webhook.endpoint.discordRequest',
  'plugin.webhook.delivery.movePending',
  'plugin.webhook.delivery.replay',
  'plugin.webhook.delivery.discard',
  'plugin.webhook.endpoint.credential.configure',
  'plugin.webhook.endpoint.credential.rotate',
  'plugin.webhook.endpoint.credential.finishRotation',
] as const);
export function isPluginWebhookEndpointSigningSecretActionIdV1(actionId: string): boolean {
  return actionId === 'plugin.webhook.endpoint.credential.configure' || actionId === 'plugin.webhook.endpoint.credential.rotate';
}

/** Who may write to an endpoint is the person's own decision: the Home refuses every automated caller, waived or not. */
export function isPluginWebhookPersonOnlyActionIdV1(actionId: string): boolean {
  return actionId === 'plugin.webhook.endpoint.routingPolicy.update';
}
/**
 * The closed set of endpoint operations a host-stamped plugin caller may run.
 * Every other endpoint operation stays present-user, and this one list is what
 * the Action registry, the CLI caller-surface guard, and the server plugin
 * route family all derive from.
 */
export const PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1 = Object.freeze([
  'plugin.webhook.endpoint.checkCorrespondence',
  'plugin.webhook.endpoint.convergeTarget',
  'plugin.webhook.endpoint.discordRequest',
] as const);
