import {
  UNSPLASH_MEDIA_SOURCE_PATHS_V1,
  UnsplashPhotoAcquireInputV1Schema,
  UnsplashPhotoAcquireResponseV1Schema,
  UnsplashPhotoSearchInputV1Schema,
  UnsplashPhotoSearchResponseV1Schema,
} from '../../plugins/contributions/mediaSource.js';
import { UNSPLASH_MEDIA_ACTION_IDS_V1 } from '../actionIdsUnsplash.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { homeDomainActionRow } from './homeDomainRow.js';

const read = {
  safety: 'safe',
  sideEffectClass: 'read',
  approval: { result: 'none' },
  mcp: true,
} as const;

export const UNSPLASH_MEDIA_ACTION_SPECS_V1 = lazyActionSpecArray(() => Object.freeze([
  homeDomainActionRow({
    ...read,
    id: UNSPLASH_MEDIA_ACTION_IDS_V1.search,
    title: 'Search Unsplash photos',
    description: 'Find Unsplash photos and return photo references, previews, and attribution. Pass the next cursor to continue a search.',
    cliPath: ['media', 'unsplash', 'search'],
    method: 'GET',
    path: UNSPLASH_MEDIA_SOURCE_PATHS_V1.search,
    inputSchema: UnsplashPhotoSearchInputV1Schema,
    outputSchema: UnsplashPhotoSearchResponseV1Schema,
  }),
  homeDomainActionRow({
    ...read,
    id: UNSPLASH_MEDIA_ACTION_IDS_V1.acquire,
    returnsContent: 'download',
    title: 'Acquire an Unsplash photo',
    description: 'Register an Unsplash download and return the linked image URL, attribution, and image bytes for offline use.',
    cliPath: ['media', 'unsplash', 'acquire'],
    method: 'POST',
    path: UNSPLASH_MEDIA_SOURCE_PATHS_V1.acquire,
    inputSchema: UnsplashPhotoAcquireInputV1Schema,
    outputSchema: UnsplashPhotoAcquireResponseV1Schema,
  }),
] as const));
