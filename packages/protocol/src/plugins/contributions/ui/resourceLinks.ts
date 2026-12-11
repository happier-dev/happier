import { z } from '../../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { SAVED_SECRET_REF_MAX_LENGTH_V1 } from '../../../account/settings/savedSecretReferenceV1.js';
import { PluginContributionIdentityV1Schema, PluginContributionLocalIdSchema } from '../../contributionIdentity.js';
import { asProtocolZod } from '../../actions/internalProtocolZodAdapter.js';
import { defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '../../actions/protocolComposableSchema.js';

const ResourceKindProtocolSchema = defineProtocolUnion([
  defineProtocolLiteral('pullRequest'), defineProtocolLiteral('issue'),
  defineProtocolLiteral('ciRun'), defineProtocolLiteral('securityAlert'),
]);
export const PluginUiResourceKindV1Schema = lazyZodSchema(() => asProtocolZod(ResourceKindProtocolSchema));
export const PluginUiResourceIntentV1Schema = defineProtocolObject({
  kind: ResourceKindProtocolSchema,
  url: defineProtocolString({ minLength: 1, pattern: '^https?://' }),
}, { policy: 'closed' });
export type PluginUiResourceIntentV1 = ReturnType<typeof PluginUiResourceIntentV1Schema.parse>;

/** Host navigation extends provider URL intents without widening provider lookup inputs. */
export const PluginUiOpenResourceIntentV1Schema = defineProtocolUnion([
  PluginUiResourceIntentV1Schema,
  defineProtocolObject({
    kind: defineProtocolLiteral('external_url'),
    url: defineProtocolString({ minLength: 1, pattern: '^https?://' }),
  }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('artifact'), artifactId: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('artifact'), artifactId: defineProtocolString({ minLength: 1 }),
    presentation: defineProtocolLiteral('share'), projectSourceId: defineProtocolString({ minLength: 1 }).optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('design_repo_work'), presentation: defineProtocolLiteral('share'),
    ref: defineProtocolObject({
      kind: defineProtocolLiteral('repo'), workspaceId: defineProtocolString({ minLength: 1 }),
      machineId: defineProtocolString({ minLength: 1 }), path: defineProtocolString({ minLength: 1 }),
    }, { policy: 'closed' }),
    name: defineProtocolString({ minLength: 1 }), repoSaveBasis: defineProtocolJsonValue(),
  }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('automation'), automationId: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('workspace_source_control'),
    workspaceId: defineProtocolString({ minLength: 1 }),
    machineId: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('saved_secret'),
    ref: defineProtocolString({ minLength: 1, maxLength: SAVED_SECRET_REF_MAX_LENGTH_V1 }),
  }, { policy: 'closed' }),
]);
export type PluginUiOpenResourceIntentV1 = ReturnType<typeof PluginUiOpenResourceIntentV1Schema.parse>;

/** Integration-owned recognition and a local or qualified destination, carried by its declared UI view. */
export const PluginUiResourceLinkV1Schema = lazyZodSchema(() => z.strictObject({
  kind: PluginUiResourceKindV1Schema,
  urlPattern: z.string().check(z.refine(value => {
    try { new RegExp(value); return true; } catch { return false; }
  }, 'Resource URL pattern must be a regular expression.')),
  destination: asProtocolZod(defineProtocolUnion([PluginContributionLocalIdSchema, PluginContributionIdentityV1Schema])),
}));
export type PluginUiResourceLinkV1 = z.infer<typeof PluginUiResourceLinkV1Schema>;
