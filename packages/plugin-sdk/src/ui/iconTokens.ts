import { PLUGIN_UI_ICON_TOKENS_V1 as canonicalPluginUiIconTokensV1 } from '@happier-dev/protocol/plugins/contributions/ui/tokens';
import { projectProtocolValue } from '../protocol/projectProtocolValue.js';
import type { PluginUiIconTokenV1 } from './publicContract.js';

/** Canonical Protocol-owned vocabulary projected without a Protocol type edge. */
export const PLUGIN_UI_ICON_TOKENS_V1: readonly PluginUiIconTokenV1[] = /* @__PURE__ */ projectProtocolValue(canonicalPluginUiIconTokensV1);
