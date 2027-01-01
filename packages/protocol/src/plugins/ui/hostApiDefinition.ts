import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PLUGIN_UI_HOST_METHODS_V1 } from './hostApiVersions.js';

/**
 * The browser-safe, static definition of the Host API contract.
 *
 * Range admission is intentionally separate: only a host decides whether a
 * guest's requested range is compatible. Mounted clients consume that same
 * selection owner when validating their separately negotiated generation.
 */

export {
  PLUGIN_UI_HOST_API_VERSIONS_V1,
  PLUGIN_UI_HOST_API_BASE_VERSION_V1,
  PLUGIN_UI_HOST_API_VERSION_V1,
  PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1,
  PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1,
  PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1,
  PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1,
  PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1,
  PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1,
  PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1,
  PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1,
  PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1,
  PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1,
  PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1,
  PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1,
  PLUGIN_UI_HOST_METHODS_V1,
  PLUGIN_UI_INSTALLED_HOST_METHODS_V1,
  PLUGIN_UI_QUESTION_PAGE_HOST_METHODS_V1,
  isPluginUiHostMethodSupportedInVersionV1,
} from './hostApiVersions.js';

export const PluginUiHostMethodV1Schema = lazyZodSchema(() => z.enum(PLUGIN_UI_HOST_METHODS_V1));
export type PluginUiHostMethodV1 = z.infer<typeof PluginUiHostMethodV1Schema>;

/**
 * The closed declarable ceiling for caller-authored hosted HTML.
 *
 * Installed code is admitted through a manifest, an immutable generation and
 * its grants, so its negotiated subset is decided by the plugin authority
 * owner. A by-value document authored inside a Session has none of those, so
 * the vocabulary it may even ASK for is capped here, beside the one method
 * tuple. It is read/act/notify only: no clipboard, Composer, navigation,
 * open-content, connected-account or current-UI-publication authority can be
 * requested, advertised or dispatched, whatever an outer message claims.
 *
 * This is a ceiling, not a grant. The mounting host still intersects it with
 * the document's own request and the currently admitted set, and every
 * individual Resource and Action keeps its ordinary admission and confirmation
 * policy.
 */
export const PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1 = Object.freeze([
  'context',
  'watchContext',
  'readResource',
  'watchResource',
  'executeAction',
  'notify',
] as const satisfies readonly PluginUiHostMethodV1[]);
export const PluginUiCallerHostedHtmlHostMethodV1Schema = lazyZodSchema(() => z.enum(
  PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1,
));
export type PluginUiCallerHostedHtmlHostMethodV1 =
  z.infer<typeof PluginUiCallerHostedHtmlHostMethodV1Schema>;

/**
 * What a caller-hosted HTML mount needs before it can serve each ceiling method. Keyed by the ceiling, so a
 * method added there without a classification (or a stale extra key) does not compile.
 */
export const PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHOD_NEEDS_V1 = Object.freeze({
  context: 'always',
  watchContext: 'always',
  readResource: 'plugin_target',
  watchResource: 'plugin_target',
  executeAction: 'always',
  notify: 'always',
} as const satisfies Readonly<Record<PluginUiCallerHostedHtmlHostMethodV1, 'always' | 'plugin_target'>>);

/** The ceiling methods a mount can serve, in ceiling order; Resources need a current plugin target. */
export function resolvePluginUiCallerHostedHtmlMountMethodsV1(input: Readonly<{ pluginTargetAvailable: boolean }>): readonly PluginUiCallerHostedHtmlHostMethodV1[] {
  return PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1.filter(method =>
    PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHOD_NEEDS_V1[method] === 'always' || input.pluginTargetAvailable);
}

/**
 * Transport operations are not host API methods. `disposeHostResource` retires
 * an established context, Resource, Composer observation, or input-lock lease;
 * it is never declarable, advertised, or a public SDK member.
 */
export const PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1 = Object.freeze([
  'disposeHostResource',
] as const);
export type PluginUiHostTransportOperationV1 =
  (typeof PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1)[number];

/** Every host method plus the transport-only operations, derived once. */
export const PluginUiHostApiRequestMethodV1Schema = lazyZodSchema(() => z.enum([
  ...PLUGIN_UI_HOST_METHODS_V1,
  ...PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1,
]));
export type PluginUiHostApiRequestMethodV1 =
  z.infer<typeof PluginUiHostApiRequestMethodV1Schema>;

/** The subscription-establishing subset remains inside the sole tuple. */
export const PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1 = Object.freeze([
  'actionControl',
  'watchCurrentUiAction',
  'watchEntityDragDrop',
  'watchContext',
  'watchResource',
  'watchComposer',
  'watchOpenableContent',
  'onHeadPress',
  'acquireComposerInputLock',
  'watchSession',
  'watchLiveStream',
  'watchPresence',
] as const satisfies readonly PluginUiHostMethodV1[]);
export const PluginUiHostSubscriptionMethodV1Schema = lazyZodSchema(() => z.enum(
  PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
));
export type PluginUiHostSubscriptionMethodV1 =
  z.infer<typeof PluginUiHostSubscriptionMethodV1Schema>;
