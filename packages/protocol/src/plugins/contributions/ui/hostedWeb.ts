import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

import { PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1 } from '../../data/hostedWebAccountDataBridgeKindV1.js';
import { PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1 } from '../../ui/mountedRenderBridgeKindV1.js';
import { PluginUiFallbackRefV1Schema } from './actions.js';
import { PluginUiCompatibilityV1Schema } from './compatibility.js';
import { PluginHostedWebSecurityPolicyV1Schema } from './hostedWebSecurity.js';
import { PluginUiDisplayV1Schema } from './tokens.js';

export const PluginHostedWebServiceRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('staticAssets'),
    assetRootId: z.string().check(z.trim(), z.minLength(1)),
  }),
  z.strictObject({
    kind: z.literal('sessionEndpoint'),
    endpointIdPath: z.string().check(z.trim(), z.minLength(1)),
  }),
]));
export type PluginHostedWebServiceRefV1 = z.infer<typeof PluginHostedWebServiceRefV1Schema>;

export const PluginHostedWebEntryV1Schema = lazyZodSchema(() => z.strictObject({
  path: z.optional(z.string().check(z.trim(), z.minLength(1))),
  query: z.optional(z.record(z.string(), z.string())),
  routeMode: z.enum(['hostOrigin', 'pathFallback']),
}));
export type PluginHostedWebEntryV1 = z.infer<typeof PluginHostedWebEntryV1Schema>;

/**
 * Bridge envelope kinds that carry no host API request: frame lifecycle plus the
 * `hostApi` wrapper that transports a canonical `PluginUiHostApiWireEnvelopeV1`.
 */
export const PLUGIN_HOSTED_WEB_BRIDGE_LIFECYCLE_KINDS_V1 = Object.freeze([
    'ready',
    'error',
    'heightChanged',
    'hostApi',
    'openExternal',
] as const);
export type PluginHostedWebBridgeLifecycleKindV1 =
  (typeof PLUGIN_HOSTED_WEB_BRIDGE_LIFECYCLE_KINDS_V1)[number];

/**
 * Strict non-host-API operation arms. Each is owned by its domain schema and
 * remains opt-in through the existing hosted-web `allowedMessages` declaration.
 */
export const PLUGIN_HOSTED_WEB_BRIDGE_OPERATION_KINDS_V1 = Object.freeze([
  PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
  PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1,
] as const);
export type PluginHostedWebBridgeOperationKindV1 =
  (typeof PLUGIN_HOSTED_WEB_BRIDGE_OPERATION_KINDS_V1)[number];

/**
 * The outer bridge vocabulary (UI-D27). Host API requests are carried only in
 * the `hostApi` lifecycle wrapper as canonical wire envelopes; an outer
 * host-method kind would bypass negotiation, cancellation, and currentness.
 * The narrow Data operation arm above is separately schema-owned and is not a
 * host method.
 */
export const PluginHostedWebBridgeMessageKindV1Schema = lazyZodSchema(() => z.enum([
  ...PLUGIN_HOSTED_WEB_BRIDGE_LIFECYCLE_KINDS_V1,
  ...PLUGIN_HOSTED_WEB_BRIDGE_OPERATION_KINDS_V1,
]));
export type PluginHostedWebBridgeMessageKindV1 = z.infer<typeof PluginHostedWebBridgeMessageKindV1Schema>;

export const PluginHostedWebBridgePolicyV1Schema = lazyZodSchema(() => z.strictObject({
  allowedMessages: z._default(z.array(PluginHostedWebBridgeMessageKindV1Schema), []),
}));
export type PluginHostedWebBridgePolicyV1 = z.infer<typeof PluginHostedWebBridgePolicyV1Schema>;

export const PluginHostedWebSandboxPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  scripts: z._default(z.boolean(), false),
  sameOrigin: z._default(z.boolean(), false),
  popups: z._default(z.boolean(), false),
  topNavigation: z._default(z.boolean(), false),
  mixedContent: z._default(z.boolean(), false),
}));
export type PluginHostedWebSandboxPolicyV1 = z.infer<typeof PluginHostedWebSandboxPolicyV1Schema>;

export const PluginHostedWebContributionV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  service: PluginHostedWebServiceRefV1Schema,
  entry: PluginHostedWebEntryV1Schema,
  bridge: PluginHostedWebBridgePolicyV1Schema,
  display: PluginUiDisplayV1Schema,
  sandbox: PluginHostedWebSandboxPolicyV1Schema,
  security: PluginHostedWebSecurityPolicyV1Schema,
  compatibility: z.optional(PluginUiCompatibilityV1Schema),
  fallback: PluginUiFallbackRefV1Schema,
}));
export type PluginHostedWebContributionV1 = z.infer<typeof PluginHostedWebContributionV1Schema>;
export type PluginHostedWebContribution = z.infer<typeof PluginHostedWebContributionV1Schema>;
export type PluginHostedWebContributionInput = z.input<typeof PluginHostedWebContributionV1Schema>;
