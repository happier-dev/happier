import type { CopiedStockMediaProviderV1 } from '../plugins/contributions/mediaSource.js';

export const COPIED_STOCK_MEDIA_ACTION_IDS_V1 = {
  pexels: { search: 'media.pexels.search', acquire: 'media.pexels.acquire' },
  pixabay: { search: 'media.pixabay.search', acquire: 'media.pixabay.acquire' },
} as const satisfies Record<CopiedStockMediaProviderV1, Readonly<{ search: string; acquire: string }>>;

export const COPIED_STOCK_MEDIA_ACTION_ID_LIST_V1 = Object.freeze([
  COPIED_STOCK_MEDIA_ACTION_IDS_V1.pexels.search,
  COPIED_STOCK_MEDIA_ACTION_IDS_V1.pexels.acquire,
  COPIED_STOCK_MEDIA_ACTION_IDS_V1.pixabay.search,
  COPIED_STOCK_MEDIA_ACTION_IDS_V1.pixabay.acquire,
] as const);
