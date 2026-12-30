/** @moduleRealm any */

import {
  PluginMediaSourceSearchInputV1Schema as searchInput,
  PluginMediaSourceSearchResultV1Schema as searchResult,
  PluginMediaSourceAcquireInputV1Schema as acquireInput,
  PluginMediaSourceAcquireResultV1Schema as acquireResult,
  type PluginMediaSourceSearchInputV1,
  type PluginMediaSourceSearchResultV1,
  type PluginMediaSourceAcquireInputV1,
  type PluginMediaSourceAcquireResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import type { ProtocolComposableSchema } from './protocol/protocolFacade.js';
import { projectProtocolValue } from './protocol/projectProtocolValue.js';

export {
  UnsplashPhotoCreditV1Schema,
  UnsplashPhotoImageUrlV1Schema,
  type UnsplashPhotoCreditV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

export type {
  PluginMediaKindV1,
  PluginMediaSourceContributionV1,
  PluginMediaSourceSearchInputV1,
  PluginMediaSourceSearchResultV1,
  PluginMediaSourceAcquireInputV1,
  PluginMediaSourceAcquireResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

export const PluginMediaSourceSearchInputV1Schema: ProtocolComposableSchema<
  PluginMediaSourceSearchInputV1, PluginMediaSourceSearchInputV1
> = /* @__PURE__ */ projectProtocolValue(searchInput);
export const PluginMediaSourceSearchResultV1Schema: ProtocolComposableSchema<
  PluginMediaSourceSearchResultV1, PluginMediaSourceSearchResultV1
> = /* @__PURE__ */ projectProtocolValue(searchResult);
export const PluginMediaSourceAcquireInputV1Schema: ProtocolComposableSchema<
  PluginMediaSourceAcquireInputV1, PluginMediaSourceAcquireInputV1
> = /* @__PURE__ */ projectProtocolValue(acquireInput);
export const PluginMediaSourceAcquireResultV1Schema: ProtocolComposableSchema<
  PluginMediaSourceAcquireResultV1, PluginMediaSourceAcquireResultV1
> = /* @__PURE__ */ projectProtocolValue(acquireResult);
