import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { REGISTRY_ASSET_ITEM_TYPES_V1 } from '../../registries/assetItemTypesV1.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { formatQualifiedPluginActionId } from '../actions/qualifiedActionId.js';
import {
  defineProtocolArray,
  defineProtocolJsonValue,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
  defineProtocolUniqueArray,
  type ProtocolSchemaOutput,
} from '../actions/protocolComposableSchema.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { readCanonicalPaddedBase64DecodedLength } from '../../crypto/base64.js';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '../openableContent.js';

const kinds = [...REGISTRY_ASSET_ITEM_TYPES_V1, 'gif'] as const;
export type PluginMediaKindV1 = (typeof kinds)[number];
const MediaKind = defineProtocolUnion([
  defineProtocolLiteral(kinds[0]),
  defineProtocolLiteral(kinds[1]),
  ...kinds.slice(2).map(kind => defineProtocolLiteral(kind)),
]);
export const PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1 = ['search', 'acquire'] as const;

export const KLIPY_MEDIA_SOURCE_PATHS_V1 = {
  search: '/v1/media-sources/klipy/search',
  acquire: '/v1/media-sources/klipy/acquire',
} as const;

/** Media delivery hosts documented by the KLIPY GIF API. Excludes the API host. */
export const KLIPY_GIF_IMAGE_ORIGINS_V1 = [
  'https://static.klipy.com',
  'https://static1.klipy.com',
  'https://static2.klipy.com',
] as const;

export const COPIED_STOCK_MEDIA_V1 = {
  pexels: {
    sourceId: 'happier.pexels', kind: 'photo', name: 'Pexels',
    paths: { search: '/v1/media-sources/pexels/search', acquire: '/v1/media-sources/pexels/acquire' },
    previewOrigins: ['https://images.pexels.com'],
    rights: { label: 'Pexels License', termsUrl: 'https://www.pexels.com/license/' },
  },
  pixabay: {
    sourceId: 'happier.pixabay', kind: 'illustration', name: 'Pixabay',
    paths: { search: '/v1/media-sources/pixabay/search', acquire: '/v1/media-sources/pixabay/acquire' },
    previewOrigins: ['https://cdn.pixabay.com'],
    rights: { label: 'Pixabay Content License', termsUrl: 'https://pixabay.com/service/license-summary/' },
  },
} as const satisfies Record<string, { kind: PluginMediaKindV1 } & Record<string, unknown>>;
export type CopiedStockMediaProviderV1 = keyof typeof COPIED_STOCK_MEDIA_V1;

export const CopiedStockMediaSearchInputV1Schema = lazyZodSchema(() => z.strictObject({
  query: z.string(),
  cursor: z.optional(z.string()),
  collection: z.optional(z.string()),
}));

export const CopiedStockMediaHomeRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('refused'),
  code: z.templateLiteral([
    z.enum(Object.keys(COPIED_STOCK_MEDIA_V1) as CopiedStockMediaProviderV1[]),
    '_',
    z.enum(['unavailable', 'not_configured']),
  ]),
}));
export type CopiedStockMediaHomeRefusalV1 = z.infer<typeof CopiedStockMediaHomeRefusalV1Schema>;

export const UNSPLASH_MEDIA_SOURCE_PATHS_V1 = {
  search: '/v1/media-sources/unsplash/search',
  acquire: '/v1/media-sources/unsplash/acquire',
} as const;
export const UNSPLASH_PHOTO_IMAGE_ORIGIN_V1 = 'https://images.unsplash.com';
export const UNSPLASH_ATTRIBUTION_ORIGIN_V1 = 'https://unsplash.com';
export { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 as UNSPLASH_PHOTO_MAX_BYTES_V1 };

/** Unsplash's default page size for GET /search/photos. */
export const UNSPLASH_PHOTO_SEARCH_PAGE_SIZE_V1 = 10;

function exactOriginUrl(origin: string) {
  return z.string().check(z.refine((value) => {
    if (value.trim() !== value || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.origin === origin && !url.username && !url.password && !url.hash;
  }));
}

export const UnsplashPhotoIdV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u)));
export const UnsplashPhotoImageUrlV1Schema = lazyZodSchema(() => exactOriginUrl(UNSPLASH_PHOTO_IMAGE_ORIGIN_V1));
export const UnsplashPhotoAttributionUrlV1Schema = lazyZodSchema(() => exactOriginUrl(UNSPLASH_ATTRIBUTION_ORIGIN_V1));
export const UnsplashPhotoCreditV1Schema = lazyZodSchema(() => z.strictObject({
  text: z.string().check(z.minLength(1)),
  url: UnsplashPhotoAttributionUrlV1Schema,
  providerUrl: UnsplashPhotoAttributionUrlV1Schema,
}));
export type UnsplashPhotoCreditV1 = z.infer<typeof UnsplashPhotoCreditV1Schema>;

const UnsplashPhotoCursorV1Schema = lazyZodSchema(() => z.string().check(
  z.regex(/^[1-9][0-9]*$/u),
  z.refine(value => Number.isSafeInteger(Number(value))),
));
export const UnsplashPhotoSearchInputV1Schema = lazyZodSchema(() => z.strictObject({
  query: z.string().check(z.trim(), z.minLength(1)),
  cursor: z.optional(UnsplashPhotoCursorV1Schema),
}));
export type UnsplashPhotoSearchInputV1 = z.infer<typeof UnsplashPhotoSearchInputV1Schema>;

export const UnsplashPhotoSearchResponseV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    photoId: UnsplashPhotoIdV1Schema,
    label: z.string().check(z.minLength(1)),
    previewUrl: UnsplashPhotoImageUrlV1Schema,
    credit: UnsplashPhotoCreditV1Schema,
  })).check(z.maxLength(UNSPLASH_PHOTO_SEARCH_PAGE_SIZE_V1)),
  nextCursor: z.optional(UnsplashPhotoCursorV1Schema),
}));
export type UnsplashPhotoSearchResponseV1 = z.infer<typeof UnsplashPhotoSearchResponseV1Schema>;

export const UnsplashPhotoAcquireInputV1Schema = lazyZodSchema(() => z.strictObject({ photoId: UnsplashPhotoIdV1Schema }));
export type UnsplashPhotoAcquireInputV1 = z.infer<typeof UnsplashPhotoAcquireInputV1Schema>;
export const UnsplashPhotoMimeTypeV1Schema = lazyZodSchema(() => z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']));
export const UnsplashPhotoAcquireResponseV1Schema = lazyZodSchema(() => z.strictObject({
  photoId: UnsplashPhotoIdV1Schema,
  imageUrl: UnsplashPhotoImageUrlV1Schema,
  credit: UnsplashPhotoCreditV1Schema,
  mimeType: UnsplashPhotoMimeTypeV1Schema,
  bytesBase64: z.string().check(z.refine(value => {
    const bytes = readCanonicalPaddedBase64DecodedLength(value);
    return bytes !== null && bytes > 0 && bytes <= HARD_OPENABLE_CONTENT_MAX_BYTES_V1;
  })),
}));
export type UnsplashPhotoAcquireResponseV1 = z.infer<typeof UnsplashPhotoAcquireResponseV1Schema>;

export const UnsplashMediaSourceErrorV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum([
    'unsplash_unavailable',
    'unsplash_not_found',
    'unsplash_rate_limited',
    'unsplash_provider_unavailable',
    'unsplash_download_registration_failed',
    'unsplash_image_unavailable',
    'unsplash_image_too_large',
  ]),
}));
export type UnsplashMediaSourceErrorV1 = z.infer<typeof UnsplashMediaSourceErrorV1Schema>;

export const PluginMediaSourceContributionV1Schema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  kinds: asProtocolZod(defineProtocolUniqueArray(MediaKind, { minItems: 1 })),
  search: asProtocolZod(PluginContributionLocalIdSchema),
  acquire: asProtocolZod(PluginContributionLocalIdSchema),
}));
export type PluginMediaSourceContributionV1 = z.infer<typeof PluginMediaSourceContributionV1Schema>;

export function pluginMediaSourcePresentationId(pluginId: string, localId: string): string {
  return `mediaSource:${pluginId}:${localId}`;
}

const NonemptyString = defineProtocolString({ minLength: 1 });
const ExternalUrl = defineProtocolString({ pattern: '^https://[^\\s]+$(?![\\s\\S])' });
/** A hosted page shows a remote preview only from origins its host admits; an inline image always shows. */
const PreviewUrl = defineProtocolString({ pattern: '^(?:https://|data:image/)[^\\s]+$(?![\\s\\S])' });
const Refusal = defineProtocolObject({
  kind: defineProtocolLiteral('refused'),
  code: NonemptyString,
}, { policy: 'closed' });

export const PluginMediaSourceSearchInputV1Schema = defineProtocolObject({
  kind: MediaKind,
  query: defineProtocolString(),
  // Filter key names and values belong to the selected provider.
  filters: defineProtocolObject({}, { policy: 'additive-open/preserve', additionalProperties: defineProtocolJsonValue() }).optional(),
  /** One of the collections this source returned (an icon set, an asset pack). */
  collection: NonemptyString.optional(),
  cursor: NonemptyString.optional(),
}, { policy: 'closed' });
export type PluginMediaSourceSearchInputV1 = ProtocolSchemaOutput<typeof PluginMediaSourceSearchInputV1Schema>;

const Rights = defineProtocolObject({
  label: NonemptyString,
  termsUrl: ExternalUrl.optional(),
}, { policy: 'closed' });
const CreditLine = defineProtocolObject({ text: NonemptyString, url: ExternalUrl.optional() }, { policy: 'closed' });
const Credit = defineProtocolUnion([CreditLine, defineProtocolLiteral(null)]);

export const PluginMediaSourceSearchResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('results'),
    items: defineProtocolArray(defineProtocolObject({
      itemRef: NonemptyString,
      label: NonemptyString,
      previewUrl: PreviewUrl.optional(),
      credit: CreditLine.optional(),
      /** The `collections` entry this item belongs to. */
      collection: NonemptyString.optional(),
    }, { policy: 'closed' })),
    /** Every collection a person can narrow this source to, in display order. */
    collections: defineProtocolArray(defineProtocolObject({
      id: NonemptyString,
      title: NonemptyString,
      rights: Rights.optional(),
      itemCount: defineProtocolNumber({ integer: true, minimum: 0 }).optional(),
      /** The person's own collection (a saved import), not one installed from the Store. */
      own: defineProtocolLiteral(true).optional(),
    }, { policy: 'closed' })).optional(),
    nextCursor: NonemptyString.optional(),
  }, { policy: 'closed' }),
  Refusal,
]);
export type PluginMediaSourceSearchResultV1 = ProtocolSchemaOutput<typeof PluginMediaSourceSearchResultV1Schema>;

export const PluginMediaSourceAcquireInputV1Schema = defineProtocolObject({
  itemRef: NonemptyString,
}, { policy: 'closed' });
export type PluginMediaSourceAcquireInputV1 = ProtocolSchemaOutput<typeof PluginMediaSourceAcquireInputV1Schema>;

type KlipyMediaManifest = Readonly<{
  id: string;
  contributes: Readonly<{ mediaSource?: readonly Pick<PluginMediaSourceContributionV1, 'search' | 'acquire'>[] }>;
}>;

function defineKlipyHomeMediaRequest<Schema>(role: keyof typeof KLIPY_MEDIA_SOURCE_PATHS_V1, inputSchema: Schema) {
  return {
    path: KLIPY_MEDIA_SOURCE_PATHS_V1[role],
    method: 'POST',
    reviewedChildRole: 'actions.execute',
    actionId: (manifest: KlipyMediaManifest) => {
      const source = manifest.contributes.mediaSource?.[0];
      if (!source) throw new Error(`Plugin ${manifest.id} declares no media source`);
      return formatQualifiedPluginActionId({ pluginId: manifest.id, localId: source[role] });
    },
    inputSchema,
  } as const;
}

/** The route map shared by the CLI transport selector and Home's signed purpose verifier. */
export const KLIPY_HOME_MEDIA_REQUESTS_V1 = {
  search: defineKlipyHomeMediaRequest('search', PluginMediaSourceSearchInputV1Schema),
  acquire: defineKlipyHomeMediaRequest('acquire', PluginMediaSourceAcquireInputV1Schema),
} as const;

export function readKlipyHomeMediaRequestV1(path: string) {
  if (path === KLIPY_HOME_MEDIA_REQUESTS_V1.search.path) return KLIPY_HOME_MEDIA_REQUESTS_V1.search;
  if (path === KLIPY_HOME_MEDIA_REQUESTS_V1.acquire.path) return KLIPY_HOME_MEDIA_REQUESTS_V1.acquire;
  return null;
}

const CopiedMedia = defineProtocolObject({
  kind: defineProtocolLiteral('bytes'),
  mediaType: defineProtocolString({ pattern: '^image/[a-zA-Z0-9!#$&^_.+-]+$(?![\\s\\S])' }),
  contentBase64: defineProtocolString({ format: 'byte', minLength: 1 }),
  rights: Rights,
  credit: Credit,
}, { policy: 'closed' });

export const CopiedStockMediaAcquireResultV1Schema = defineProtocolUnion([CopiedMedia, Refusal]);
export type CopiedStockMediaAcquireResultV1 = ProtocolSchemaOutput<typeof CopiedStockMediaAcquireResultV1Schema>;

export const PluginMediaSourceAcquireResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('link'),
    url: ExternalUrl,
    rights: Rights,
    credit: Credit,
  }, { policy: 'closed' }),
  CopiedMedia,
  Refusal,
]);
export type PluginMediaSourceAcquireResultV1 = ProtocolSchemaOutput<typeof PluginMediaSourceAcquireResultV1Schema>;

export const UNSPLASH_MEDIA_SOURCE_ID_V1 = 'happier.unsplash';

/** One admitted source a mounted page can browse for one kind of media. */
export const PluginUiMediaSourceV1Schema = lazyZodSchema(() => z.strictObject({
  sourceId: z.string().check(z.minLength(1)),
  kind: asProtocolZod(MediaKind),
  name: z.string().check(z.minLength(1)),
  /** `linked` media stays at its provider and is credited; `copied` media is stored with the document. */
  delivery: z.enum(['linked', 'copied']),
  /** The installed packs and the built-in starter answer without a network. */
  offline: z.optional(z.literal(true)),
}));
export type PluginUiMediaSourceV1 = z.infer<typeof PluginUiMediaSourceV1Schema>;

const mediaSourceSelection = { sourceId: z.string().check(z.minLength(1)), kind: asProtocolZod(MediaKind) };
/**
 * A mounted page browses the Account's admitted media sources in its own layout: it lists them, searches one, and
 * acquires the chosen item. The host owns admission, dispatch and provider credentials.
 */
export const PluginUiBrowseMediaRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('sources'), kinds: z.array(asProtocolZod(MediaKind)).check(z.minLength(1)) }),
  z.strictObject({
    op: z.literal('search'), ...mediaSourceSelection, query: z.string(),
    collection: z.optional(z.string().check(z.minLength(1))), cursor: z.optional(z.string().check(z.minLength(1))),
  }),
  z.strictObject({ op: z.literal('acquire'), ...mediaSourceSelection, itemRef: z.string().check(z.minLength(1)) }),
]));
export type PluginUiBrowseMediaRequestV1 = z.infer<typeof PluginUiBrowseMediaRequestV1Schema>;

const PluginUiMediaRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('refused'), code: z.string().check(z.minLength(1)), message: z.optional(z.string()),
}));
/** A linked photo arrives with an offline copy, so the page can store both. */
const PluginUiLinkedImageV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('linked_image'), image: UnsplashPhotoAcquireResponseV1Schema,
}));
export const PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1 = {
  sources: lazyZodSchema(() => z.strictObject({ kind: z.literal('sources'), sources: z.array(PluginUiMediaSourceV1Schema) })),
  search: lazyZodSchema(() => z.union([PluginUiMediaRefusalV1Schema, asProtocolZod(PluginMediaSourceSearchResultV1Schema)])),
  acquire: lazyZodSchema(() => z.union([
    PluginUiMediaRefusalV1Schema, PluginUiLinkedImageV1Schema, asProtocolZod(PluginMediaSourceAcquireResultV1Schema),
  ])),
} as const;
export type PluginUiBrowseMediaResultV1<TOp extends PluginUiBrowseMediaRequestV1['op'] = PluginUiBrowseMediaRequestV1['op']> =
  z.infer<(typeof PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1)[TOp]>;

type DeclaredAction = Readonly<{
  id: string;
  scopes: readonly string[];
  surfaces: readonly string[];
  dangerLevel: string;
}>;

export function validatePluginMediaSourceContributionsV1(
  value: Readonly<{ mediaSource: readonly PluginMediaSourceContributionV1[]; actions: readonly DeclaredAction[] }>,
  ctx: z.core.$RefinementCtx,
): void {
  if (value.mediaSource.length === 0) return;
  const sourceIds = new Set<string>();
  const actionsById = new Map(value.actions.map(action => [action.id, action]));
  value.mediaSource.forEach((source, index) => {
    if (sourceIds.has(source.id)) {
      ctx.addIssue({ code: 'custom', path: ['mediaSource', index, 'id'], message: 'Duplicate media source contribution id' });
    }
    sourceIds.add(source.id);
    for (const role of PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1) {
      const action = actionsById.get(source[role]);
      if (!action?.scopes.includes('global') || !action.surfaces.includes('ui')) {
        ctx.addIssue({
          code: 'custom', path: ['mediaSource', index, role],
          message: 'Media source roles must reference declared same-plugin global UI Actions',
        });
      } else if (role === 'search' && action.dangerLevel !== 'safe') {
        ctx.addIssue({ code: 'custom', path: ['mediaSource', index, role], message: 'Media source search must be a safe Action' });
      }
    }
  });
}
