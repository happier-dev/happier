import { PluginUiResourceIntentV1Schema as canonicalSchema, PluginUiOpenResourceIntentV1Schema as canonicalOpenSchema,
    type PluginUiResourceIntentV1 as CanonicalPluginUiResourceIntentV1, type PluginUiOpenResourceIntentV1 as CanonicalPluginUiOpenResourceIntentV1,
    type PluginUiOpenResourceAnchorV1 as CanonicalPluginUiOpenResourceAnchorV1 } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export { parsePluginUiOpenResourceRequestV1 } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';

export type PluginUiResourceIntentV1 = CanonicalPluginUiResourceIntentV1;
/** Stored resource intents shared by feature protocols; live host requests also admit exact checkout files. */
export const PluginUiResourceIntentV1Schema: ProtocolComposableSchema<PluginUiResourceIntentV1> = canonicalSchema;
export type PluginUiOpenResourceIntentV1 = CanonicalPluginUiOpenResourceIntentV1;
export const PluginUiOpenResourceIntentV1Schema: ProtocolComposableSchema<PluginUiOpenResourceIntentV1> = canonicalOpenSchema;
/** The control that opened a presentation, in the guest's own viewport; see `PluginOpenResourceOptions.anchor`. */
export type PluginUiOpenResourceAnchorV1 = CanonicalPluginUiOpenResourceAnchorV1;
