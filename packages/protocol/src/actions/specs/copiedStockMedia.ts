import {
  COPIED_STOCK_MEDIA_V1,
  CopiedStockMediaAcquireResultV1Schema,
  CopiedStockMediaSearchInputV1Schema,
  PluginMediaSourceAcquireInputV1Schema,
  PluginMediaSourceSearchResultV1Schema,
  type CopiedStockMediaProviderV1,
} from '../../plugins/contributions/mediaSource.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { COPIED_STOCK_MEDIA_ACTION_IDS_V1 } from '../copiedStockMediaActionIdsV1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { homeDomainActionRow } from './homeDomainRow.js';

const read = {
  safety: 'safe',
  sideEffectClass: 'read',
  approval: { result: 'none' },
} as const;
const search = {
  ...read,
  method: 'GET',
  inputSchema: CopiedStockMediaSearchInputV1Schema,
  outputSchema: asProtocolZod(PluginMediaSourceSearchResultV1Schema),
} as const;
const acquire = {
  ...read,
  method: 'POST',
  inputSchema: asProtocolZod(PluginMediaSourceAcquireInputV1Schema),
  outputSchema: asProtocolZod(CopiedStockMediaAcquireResultV1Schema),
} as const;

function stockMediaMetadata(provider: CopiedStockMediaProviderV1, operation: 'search' | 'acquire') {
  const { name, paths } = COPIED_STOCK_MEDIA_V1[provider];
  return {
    title: operation === 'search' ? `Search ${name} stock media` : `Copy ${name} stock media`,
    description: operation === 'search'
      ? `Find ${name} stock media and return item references, previews, and credit. Pass the next cursor to continue a search.`
      : `Read the image bytes, licence, and credit for an item returned by ${name} search.`,
    cliPath: ['media', provider, operation],
    mcpToolName: COPIED_STOCK_MEDIA_ACTION_IDS_V1[provider][operation].replaceAll('.', '_'),
    path: paths[operation],
  };
}

export const COPIED_STOCK_MEDIA_ACTION_SPECS_V1 = lazyActionSpecArray(() => Object.freeze([
  homeDomainActionRow({ ...search, ...stockMediaMetadata('pexels', 'search'), id: COPIED_STOCK_MEDIA_ACTION_IDS_V1.pexels.search }),
  homeDomainActionRow({ ...acquire, ...stockMediaMetadata('pexels', 'acquire'), id: COPIED_STOCK_MEDIA_ACTION_IDS_V1.pexels.acquire, returnsContent: 'download' }),
  homeDomainActionRow({ ...search, ...stockMediaMetadata('pixabay', 'search'), id: COPIED_STOCK_MEDIA_ACTION_IDS_V1.pixabay.search }),
  homeDomainActionRow({ ...acquire, ...stockMediaMetadata('pixabay', 'acquire'), id: COPIED_STOCK_MEDIA_ACTION_IDS_V1.pixabay.acquire, returnsContent: 'download' }),
] as const));
