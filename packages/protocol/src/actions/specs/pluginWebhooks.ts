import type { PreNormalizedActionSpec } from './definition.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { PluginWebhookActionHttpPathsV1, PluginWebhookPluginSurfaceActionHttpPathsV1, PluginWebhookActionInputSchemasV1, PluginWebhookActionOutputSchemasV1, PluginWebhookEndpointEnsureResultV1Schema, PluginWebhookEndpointReadResultV1Schema, isPluginWebhookPluginSurfaceActionIdV1, type PluginWebhookActionIdV1 } from '../../plugins/webhooks/endpointV1.js';

import { isPluginWebhookEndpointSigningSecretActionIdV1, PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1, PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1 } from '../../plugins/webhooks/endpointActionIdsV1.js';
import {
  PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1, PluginWebhookAccountSafeStatusResultV1Schema,
  PluginWebhookAccountStatusRequestV1Schema,
} from '../../plugins/webhooks/statusV1.js';
import { homeDomainActionRow } from './homeDomainRow.js';
import { redactObservationInputPaths } from './observationRedaction.js';
import { HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, PrivateWebhookCredentialResultV1Schema,
  SignedPrivateWebhookCredentialV1Schema } from '../../plugins/webhooks/privateWebhookBrokerV1.js';

export const PLUGIN_WEBHOOK_STATUS_ACTION_SPECS = lazyActionSpecArray(() => [{
  ...homeDomainActionRow({
    id: PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1,
    title: 'Read webhook status',
    description: 'Read endpoint readiness and delivery status for the current Account.',
    inputHints: { description: 'Read endpoint readiness and delivery status for the current Account.', fields: [], },
    approval: { result: 'none' },
    safety: 'safe',
    sideEffectClass: 'read',
    cliPath: ['plugins', 'webhooks', 'status'],
    mcp: true,
    path: PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1,
    inputSchema: PluginWebhookAccountStatusRequestV1Schema,
    outputSchema: PluginWebhookAccountSafeStatusResultV1Schema,
  }),
  bindings: { mcpToolName: PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1.replaceAll('.', '_') },
}, {
  id: PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1,
  title: 'Update private webhook credential',
  description: 'Enroll, rotate or withdraw the signed credential for one webhook endpoint on its private Broker.',
  approval: { result: 'required' },
  approvalPolicy: { uiConfirmation: 'policy' },
  executionPlacement: 'client',
  requiredAuthority: 'present_user',
  safety: 'danger',
  sideEffectClass: 'danger', changesAccount: true,
  placements: [],
  surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false },
  approvalInputCustody: 'live_only',
  projectObservationInput: redactObservationInputPaths('request.envelope', 'signature'),
  approvalPresentation: { technicalInputPaths: ['request.envelope', 'signature'] },
  inputHints: { fields: [
    { path: 'request.operation', title: 'Credential operation', widget: 'text' },
    { path: 'request.endpointId', title: 'Webhook endpoint', widget: 'text' },
    { path: 'request.endpointRevision', title: 'Endpoint revision', widget: 'number' },
  ] },
  inputSchema: SignedPrivateWebhookCredentialV1Schema,
  outputSchema: PrivateWebhookCredentialResultV1Schema,
  serverTransport: { method: 'POST', path: HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 },
}] as const satisfies readonly PreNormalizedActionSpec[]);

// Observation is applied again on retained receipt reads. Derive from the
// canonical unrefined result objects while accepting an already omitted URL.
const EnsureObservationInputSchema = lazyZodSchema(() => z.partial(PluginWebhookEndpointEnsureResultV1Schema, { publicUrl: true }));
const ReadObservationInputSchema = lazyZodSchema(() => z.partial(PluginWebhookEndpointReadResultV1Schema, { publicUrl: true }));

export const PLUGIN_WEBHOOK_ACTION_TITLES: Readonly<Record<PluginWebhookActionIdV1, string>> = Object.freeze({
  'plugin.webhook.endpoint.ensure': 'Ensure webhook endpoint',
  'plugin.webhook.endpoint.read': 'Read webhook endpoint',
  'plugin.webhook.endpoint.revoke': 'Revoke webhook endpoint',
  'plugin.webhook.endpoint.retarget': 'Retarget webhook endpoint',
  'plugin.webhook.endpoint.routingPolicy.update': 'Update webhook sender allow-list',
  'plugin.webhook.endpoint.checkCorrespondence': 'Check webhook endpoint correspondence',
  'plugin.webhook.endpoint.convergeTarget': 'Converge webhook endpoint target',
  'plugin.webhook.endpoint.discordRequest': 'Use the Home\'s Discord bot',
  'plugin.webhook.delivery.movePending': 'Move pending webhook deliveries',
  'plugin.webhook.delivery.replay': 'Replay webhook delivery',
  'plugin.webhook.delivery.discard': 'Discard webhook delivery',
  'plugin.webhook.endpoint.credential.configure': 'Configure webhook credential',
  'plugin.webhook.endpoint.credential.rotate': 'Rotate webhook credential',
  'plugin.webhook.endpoint.credential.finishRotation': 'Finish webhook credential rotation',
});

const personDescriptions: Partial<Record<PluginWebhookActionIdV1, string>> = {
  'plugin.webhook.delivery.discard': 'Discard the selected plugin webhook delivery.',
  'plugin.webhook.delivery.replay': 'Ask the plugin to handle the selected webhook delivery again.',
};

export const PLUGIN_WEBHOOK_MOVE_PENDING_SURFACE = {
  id: 'plugin.webhook.delivery.movePending', surfaces: { api: false },
} as const;

export function createPluginWebhookActionSpec(actionId: PluginWebhookActionIdV1): PreNormalizedActionSpec {
  // A plugin-surface endpoint operation is never offered on a present-user
  // surface: the caller identity it authorizes against is host-stamped plugin
  // provenance, which a `ui`/`cli` invocation cannot supply.
  const isPluginSurface = isPluginWebhookPluginSurfaceActionIdV1(actionId);
  const readOnly = actionId === 'plugin.webhook.endpoint.read'
    || actionId === 'plugin.webhook.endpoint.checkCorrespondence';
  const automationDeliveryControl = actionId === 'plugin.webhook.delivery.replay'
    || actionId === 'plugin.webhook.delivery.discard' || actionId === PLUGIN_WEBHOOK_MOVE_PENDING_SURFACE.id;
  const credentialWrite = isPluginWebhookEndpointSigningSecretActionIdV1(actionId);
  return {
    id: actionId, approval: credentialWrite ? { flow: 'blocking', result: 'required' }
      : readOnly || actionId === 'plugin.webhook.endpoint.ensure'
      || actionId === 'plugin.webhook.endpoint.routingPolicy.update'
      || automationDeliveryControl
      ? { result: 'required' } : { result: 'none' },
    ...(automationDeliveryControl
      ? { requiredAuthority: 'account_automation' as const, approvalPolicy: { uiConfirmation: 'policy' as const } } : {}),
    // Creating the address, reading it again and choosing who may write to it are the person's own steps in the page
    // that sets it up or deletes it.
    ...(actionId === 'plugin.webhook.endpoint.ensure' || actionId === 'plugin.webhook.endpoint.read'
      || actionId === 'plugin.webhook.endpoint.routingPolicy.update'
      ? { approvalPolicy: { mountedHostedUiDirect: true as const } } : {}),
    ...(actionId === 'plugin.webhook.endpoint.revoke' ? {
      irreversible: true as const,
      // The person confirmed deleting what the endpoint was made for; an endpoint something else uses stays.
      approvalPolicy: { mountedHostedUiDirect: (input: unknown) =>
        typeof input === 'object' && input !== null && 'onlyIfUnused' in input && input.onlyIfUnused === true },
    } : {}),
    title: PLUGIN_WEBHOOK_ACTION_TITLES[actionId],
    description: actionId === 'plugin.webhook.endpoint.credential.configure' || actionId === 'plugin.webhook.endpoint.credential.rotate'
      ? 'Set the signing secret of one Account-owned webhook endpoint. A person enters it in Settings > Plugins > Webhooks.'
      : 'Manage one Account-owned webhook endpoint through the canonical Webhook ingress owner.',
    executionPlacement: 'account',
    safety: readOnly ? 'safe' : 'danger',
    placements: [],
    surfaces: {
      ui: !isPluginSurface,
      voice: false,
      agent: automationDeliveryControl,
      mcp: automationDeliveryControl,
      cli: !isPluginSurface,
      rpc: false,
      ...(actionId === PLUGIN_WEBHOOK_MOVE_PENDING_SURFACE.id ? PLUGIN_WEBHOOK_MOVE_PENDING_SURFACE.surfaces : {}),
    },
    sideEffectClass: readOnly ? 'read' : 'write', changesAccount: !readOnly,
    outputSchema: PluginWebhookActionOutputSchemasV1[actionId],
    ...(actionId === 'plugin.webhook.endpoint.ensure' ? {
      approvalResultCustody: 'live_only' as const,
      projectObservationOutput: (output: unknown) => {
        const result = EnsureObservationInputSchema.parse(output);
        return {
          webhookEndpointId: result.webhookEndpointId,
          revision: result.revision,
          readiness: result.readiness,
        };
      },
    } : {}),
    ...(actionId === 'plugin.webhook.endpoint.read' ? {
      approvalResultCustody: 'live_only' as const,
      projectObservationOutput: (output: unknown) => {
        const result = ReadObservationInputSchema.parse(output);
        return {
          webhookEndpointId: result.webhookEndpointId,
          revision: result.revision,
          contribution: result.contribution,
          targetMaterialization: result.targetMaterialization,
          sourceInstanceId: result.sourceInstanceId,
          routing: result.routing,
          readiness: result.readiness,
          createdAt: result.createdAt,
          ...(result.revokedAt === undefined ? {} : { revokedAt: result.revokedAt }),
        };
      },
    } : {}),
    // Moving the address to the computer the person already chose for this connection is no new wish: it runs
    // whenever that computer starts, where a question would only stop their messages.
    ...(actionId === 'plugin.webhook.endpoint.convergeTarget' ? { approvalPolicy: { directSurfaces: ['plugin' as const] } } : {}),
    // Message text and files are the conversation's, never an observer's.
    ...(actionId === 'plugin.webhook.endpoint.discordRequest' ? {
      // No question per request: the person approved the bot for this one place and set up what the connection sends there.
      // A connection with its own bot token makes the same call with no Action at all. The Home still checks the plugin, person and place.
      approvalPolicy: { directSurfaces: ['plugin' as const] },
      projectObservationInput: redactObservationInputPaths('request.message', 'request.attachments', 'request.threadName'),
      projectObservationOutput: () => ({}),
    } : {}),
    ...(credentialWrite
      ? {
          projectObservationInput: redactObservationInputPaths('providerSigningSecret'),
          projectObservationOutput: redactObservationInputPaths('oneTimeGeneratedSecret'),
          approvalInputCustody: 'live_only' as const,
          approvalResultCustody: 'live_only' as const,
        }
      : {}),
    inputSchema: PluginWebhookActionInputSchemasV1[actionId],
    inputHints: { description: personDescriptions[actionId], fields: actionId === 'plugin.webhook.endpoint.revoke'
      ? [{ path: 'onlyIfUnused', title: 'Leave it when a trigger still uses it', widget: 'boolean' }] : credentialWrite ? [{ path: 'providerSigningSecret', title: 'Provider signing secret', widget: 'secret' }] : [] },
    serverTransport: {
      method: 'POST',
      path: isPluginWebhookPluginSurfaceActionIdV1(actionId)
        ? PluginWebhookPluginSurfaceActionHttpPathsV1[actionId]
        : PluginWebhookActionHttpPathsV1[actionId],
    },
  };
}
