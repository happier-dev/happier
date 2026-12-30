import { lazyZodSchema } from '../../lazyZodSchema.js';
import * as zMini from '../../zodRuntimePolicy.js';
import { z } from '../../zodRuntimePolicy.js';
import {
  FrameBridgeEnvelopeBaseV1Schema,
  FrameBridgeHostToFrameEnvelopeBaseV1Schema,
  FrameBridgeResponseEnvelopeBaseV1Schema,
  FrameBridgeResponseKindV1Schema,
} from '../../frameBridge/frameBridgeEnvelopeV1.js';
import {
  isExactPluginHostedWebBridgeOriginV1,
  PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1,
  readPluginHostedWebBridgeFrameOriginV1,
  resolvePluginHostedWebNativeArtifactFrameOriginV1,
  type PluginHostedWebNativeArtifactFramePlatformV1,
} from './hostedWebBridgeOrigin.js';
export {
  isExactPluginHostedWebBridgeOriginV1,
  PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1,
  readPluginHostedWebBridgeFrameOriginV1,
  resolvePluginHostedWebNativeArtifactFrameOriginV1,
  type PluginHostedWebNativeArtifactFramePlatformV1,
};

import {
  PluginHostedWebBridgeMessageKindV1Schema,
} from '../contributions/ui/hostedWeb.js';
import {
  PluginHostedWebAccountDataBridgeChangeV1Schema,
} from '../data/hostedWebAccountDataBridgeV1.js';
import { PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1 } from '../data/hostedWebAccountDataBridgeKindV1.js';
import { PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1 } from './mountedRenderBridgeKindV1.js';
import { HostedMountedRenderHostMessageV1Schema } from './mountedRenderV1.js';
import { PluginUiJsonValueV1Schema } from '../contributions/ui/json.js';
import {
  PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
  PluginUiHostApiWireEnvelopeV1Schema,
  PluginUiHostApiWireIdentityV1Schema,
} from './hostApiWire.js';
import { PLUGIN_UI_HOST_API_BASE_VERSION_V1 } from './hostApiDefinition.js';
import { PluginUiLaunchInputV1Schema, PluginUiSubPathV1Schema } from './semanticCommands.js';
import { ComposerRefV1Schema } from './composerRef.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';

const BridgeIdSchema = z.string().check(z.trim(), z.minLength(1));
const ComposerRefV1ZodSchema = asProtocolZod(ComposerRefV1Schema);

const BridgeOriginSchema = z.union([z.literal('null'), z.string().check(z.trim(), z.url(), z.refine(isExactPluginHostedWebBridgeOriginV1, {
  message: 'Hosted-web bridge origins must be exact absolute origins.',
}))]);

/** Source adapters supply these transport facts before the common ready handshake. */
export const PluginHostedWebBridgeBootstrapConfigV1Schema = z.strictObject({
  identity: PluginUiHostApiWireIdentityV1Schema,
  frameOrigin: BridgeOriginSchema,
  hostOrigin: z.string().check(z.refine((value) => {
    // The web document's immediate parent is the sandboxed URL wrapper.
    if (value === 'null') return true;
    try {
      const url = new URL(value);
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
    } catch {
      return false;
    }
  }, 'Expected an opaque or exact HTTP(S) host origin.')),
});
export type PluginHostedWebBridgeBootstrapConfigV1 = z.infer<typeof PluginHostedWebBridgeBootstrapConfigV1Schema>;

const PluginHostedWebBridgeEnvelopeBaseV1Schema = FrameBridgeEnvelopeBaseV1Schema;

export const PluginHostedWebBridgeEnvelopeV1Schema =
  lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(PluginHostedWebBridgeEnvelopeBaseV1Schema, {
    kind: PluginHostedWebBridgeMessageKindV1Schema,
    payload: PluginUiJsonValueV1Schema,
    file: z.optional(z.custom<Blob>(value => typeof Blob === 'function' && value instanceof Blob)),
  })).check(z.refine(message => !message.file || message.kind === 'hostApi')));
export type PluginHostedWebBridgeEnvelopeV1 =
  z.infer<typeof PluginHostedWebBridgeEnvelopeV1Schema>;

export const PluginHostedFrameOpenExternalPayloadV1Schema = z.strictObject({
  url: z.string().check(z.trim(), z.minLength(1)),
});

export const PluginHostedWebBridgeResponseKindV1Schema = FrameBridgeResponseKindV1Schema;
export type PluginHostedWebBridgeResponseKindV1 =
  z.infer<typeof PluginHostedWebBridgeResponseKindV1Schema>;

export const PluginHostedWebBridgeResponseEnvelopeV1Schema =
  lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(FrameBridgeResponseEnvelopeBaseV1Schema, {
    payload: PluginUiJsonValueV1Schema,
  })));
export type PluginHostedWebBridgeResponseEnvelopeV1 =
  z.infer<typeof PluginHostedWebBridgeResponseEnvelopeV1Schema>;

/**
 * The bridge envelope kinds the HOST may originate (EU-8).
 *
 * `hostApi` transports canonical request/response/subscription wire. `bootstrap`
 * is a separate strict host-only record sent after a frame is ready, so it does
 * not become an author-declared guest message kind or a generic JSON channel.
 */
export const PLUGIN_HOSTED_WEB_BRIDGE_HOST_MESSAGE_KINDS_V1 = Object.freeze([
  'hostApi',
  'bootstrap',
  PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
  PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1,
] as const);
export const PluginHostedWebBridgeHostMessageKindV1Schema = z.enum(
  PLUGIN_HOSTED_WEB_BRIDGE_HOST_MESSAGE_KINDS_V1,
);
export type PluginHostedWebBridgeHostMessageKindV1 =
  z.infer<typeof PluginHostedWebBridgeHostMessageKindV1Schema>;

/**
 * The unsolicited host->frame envelope: the transport's push direction.
 *
 * The bridge used to be request/response only — a frame could ask and be
 * answered, and nothing else. That left `watchContext`, dynamic-resource
 * invalidation, host-side retirement and launch/theme updates with no way to
 * reach a mounted hosted-web surface at all.
 *
 * Two things make this envelope structurally distinct from the other two, both
 * of which are `.strict()` extensions of the same base:
 *
 * - `direction: 'hostToFrame'` is present ONLY here, so a hostile frame that
 *   reflects or replays a host push at the host fails the guest->host parse
 *   closed (`invalid_message`) instead of being accepted as a request;
 * - the payload is the canonical wire envelope itself rather than free JSON, so
 *   the push channel cannot grow a vocabulary the request path does not have.
 *
 * `sequence` is the host's own monotonic push counter and is deliberately NOT a
 * `requestSequence`: a push answers no request, which is how the guest tells the
 * two apart.
 */
export const PluginHostedWebBridgeHostApiMessageEnvelopeV1Schema =
  lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(FrameBridgeHostToFrameEnvelopeBaseV1Schema, {
    kind: z.literal('hostApi'),
    payload: PluginUiHostApiWireEnvelopeV1Schema,
  })));

/**
 * Frame bootstrap is limited to facts a hosted renderer needs to create the
 * canonical SDK client and receive its current navigation argument. The base
 * envelope supplies the opaque instance address and mount nonce; the
 * explicit origin binds the postMessage peer. A Composer-mounted frame alone
 * receives its exact host-stamped Composer ref; generic mounts omit it.
 * Account, runtime target, lifecycle currentness and host-installed methods
 * are intentionally absent.
 */
export const PluginHostedWebBridgeBootstrapPayloadV1Schema = z.strictObject({
  apiVersion: z.literal(PLUGIN_UI_HOST_API_BASE_VERSION_V1),
  wireVersion: z.literal(PLUGIN_UI_HOST_API_WIRE_VERSION_V1),
  identity: PluginUiHostApiWireIdentityV1Schema,
  /** Installed source metadata for SDK authoring, never wire authority. */
  authorPlugin: z.optional(z.strictObject({ id: BridgeIdSchema, version: BridgeIdSchema })),
  subPath: zMini.optional(PluginUiSubPathV1Schema),
  launchInput: zMini.optional(PluginUiLaunchInputV1Schema),
  /** One staged explicit open for this physical mount; restored pages omit it. */
  launch: zMini.optional(z.strictObject({
    kind: z.literal('explicit'),
    input: zMini.optional(PluginUiLaunchInputV1Schema),
  })),
  composerRef: zMini.optional(ComposerRefV1ZodSchema),
  capabilities: z.optional(z.strictObject({
    accountData: z.boolean(),
    mountedRender: z.optional(z.literal(true)),
    questionPage: z.optional(z.literal(true)),
  })),
  initialContext: zMini.optional(PluginUiJsonValueV1Schema),
});
export type PluginHostedWebBridgeBootstrapPayloadV1 =
  z.infer<typeof PluginHostedWebBridgeBootstrapPayloadV1Schema>;

export const PluginHostedWebBridgeBootstrapEnvelopeV1Schema =
  lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(FrameBridgeHostToFrameEnvelopeBaseV1Schema, {
    origin: BridgeOriginSchema,
    kind: z.literal('bootstrap'),
    payload: PluginHostedWebBridgeBootstrapPayloadV1Schema,
  })));
export type PluginHostedWebBridgeBootstrapEnvelopeV1 =
  z.infer<typeof PluginHostedWebBridgeBootstrapEnvelopeV1Schema>;

/**
 * The Data-owned hosted-query push. It shares the one authenticated bridge
 * base, nonce, and host sequence with host API delivery while retaining a
 * strict Data payload rather than borrowing the host-API wire envelope.
 */
export const PluginHostedWebBridgeAccountDataMessageEnvelopeV1Schema =
  lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(FrameBridgeHostToFrameEnvelopeBaseV1Schema, {
    kind: z.literal(PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1),
    payload: PluginHostedWebAccountDataBridgeChangeV1Schema,
  })));
export type PluginHostedWebBridgeAccountDataMessageEnvelopeV1 =
  z.infer<typeof PluginHostedWebBridgeAccountDataMessageEnvelopeV1Schema>;

const PluginHostedWebBridgeMountedRenderEnvelopeV1Schema = lazyZodSchema(() =>
  z.strictObject({ ...FrameBridgeHostToFrameEnvelopeBaseV1Schema.shape,
    kind: z.literal(PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1),
    payload: HostedMountedRenderHostMessageV1Schema,
  }));

export const PluginHostedWebBridgeHostMessageEnvelopeV1Schema = z.union([
  PluginHostedWebBridgeHostApiMessageEnvelopeV1Schema,
  PluginHostedWebBridgeBootstrapEnvelopeV1Schema,
  PluginHostedWebBridgeAccountDataMessageEnvelopeV1Schema,
  PluginHostedWebBridgeMountedRenderEnvelopeV1Schema,
]);
export type PluginHostedWebBridgeHostMessageEnvelopeV1 =
  z.infer<typeof PluginHostedWebBridgeHostMessageEnvelopeV1Schema>;
