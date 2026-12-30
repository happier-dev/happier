import {
  defineProtocolArray,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
  PluginUiResourceIntentV1Schema,
  TriageEntryRefV1Schema,
} from '@happier-dev/plugin-sdk/protocol';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginContributionIdentityV1Schema } from '@happier-dev/plugin-sdk/manifest';
import {
  TriageEntryLocatorV1Schema,
  TriageSourceInstanceRefV1Schema,
} from './identity.js';
import { TriageConfiguredSourceConnectedAccountInstanceV1Schema } from './instances.js';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from './bounds.js';

export const TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 = 'entries/resolve-resource-v1';

export const TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1 = {
  pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
  localId: TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1,
} as const;

export const TriageResolveResourceActionInputV1Schema = defineProtocolUnion([
  defineProtocolObject({
    v: defineProtocolLiteral(1),
    resource: PluginUiResourceIntentV1Schema,
    configuredOrder: defineProtocolObject({
      source: PluginContributionIdentityV1Schema,
      preferredAccount: QualifiedConnectedAccountRefSchema.optional(),
    }, { policy: 'closed' }).optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    v: defineProtocolLiteral(1),
    kind: defineProtocolLiteral('pullRequestForSession'),
    reference: defineProtocolUnion([
      defineProtocolString({ minLength: 1 }),
      defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    ]),
    sessionId: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    v: defineProtocolLiteral(1),
    kind: defineProtocolLiteral('conversationAmongLinks'),
    links: defineProtocolArray(defineProtocolObject({
      url: defineProtocolString(),
      title: defineProtocolString().optional(),
    }, { policy: 'closed' })),
  }, { policy: 'closed' }),
]);

export const TriageResolveResourceActionResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('resolved'),
    entryRef: TriageEntryRefV1Schema,
    sourceInstance: TriageSourceInstanceRefV1Schema,
    locator: TriageEntryLocatorV1Schema,
    configured: TriageConfiguredSourceConnectedAccountInstanceV1Schema.optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('unavailable'),
    code: defineProtocolLiteral('sourceUnavailable'),
    remedy: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
]);

export type TriageResolveResourceActionInputV1 = ReturnType<typeof TriageResolveResourceActionInputV1Schema.parse>;
export type TriageResolveResourceActionResultV1 = ReturnType<typeof TriageResolveResourceActionResultV1Schema.parse>;
