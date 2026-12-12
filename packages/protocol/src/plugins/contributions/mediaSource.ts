import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { REGISTRY_ASSET_ITEM_TYPES_V1 } from '../../registries/assetItemTypesV1.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import {
  defineProtocolArray,
  defineProtocolJsonValue,
  defineProtocolLiteral,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
  defineProtocolUniqueArray,
  type ProtocolSchemaOutput,
} from '../actions/protocolComposableSchema.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';

const kinds = [...REGISTRY_ASSET_ITEM_TYPES_V1, 'gif'] as const;
export type PluginMediaKindV1 = (typeof kinds)[number];
const MediaKind = defineProtocolUnion([
  defineProtocolLiteral(kinds[0]),
  defineProtocolLiteral(kinds[1]),
  ...kinds.slice(2).map(kind => defineProtocolLiteral(kind)),
]);
export const PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1 = ['search', 'acquire'] as const;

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
const Refusal = defineProtocolObject({
  kind: defineProtocolLiteral('refused'),
  code: NonemptyString,
}, { policy: 'closed' });

export const PluginMediaSourceSearchInputV1Schema = defineProtocolObject({
  kind: MediaKind,
  query: defineProtocolString(),
  // Filter key names and values belong to the selected provider.
  filters: defineProtocolObject({}, { policy: 'additive-open/preserve', additionalProperties: defineProtocolJsonValue() }).optional(),
  cursor: NonemptyString.optional(),
}, { policy: 'closed' });
export type PluginMediaSourceSearchInputV1 = ProtocolSchemaOutput<typeof PluginMediaSourceSearchInputV1Schema>;

export const PluginMediaSourceSearchResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('results'),
    items: defineProtocolArray(defineProtocolObject({
      itemRef: NonemptyString,
      label: NonemptyString,
      previewUrl: ExternalUrl.optional(),
    }, { policy: 'closed' })),
    nextCursor: NonemptyString.optional(),
  }, { policy: 'closed' }),
  Refusal,
]);
export type PluginMediaSourceSearchResultV1 = ProtocolSchemaOutput<typeof PluginMediaSourceSearchResultV1Schema>;

export const PluginMediaSourceAcquireInputV1Schema = defineProtocolObject({
  itemRef: NonemptyString,
}, { policy: 'closed' });
export type PluginMediaSourceAcquireInputV1 = ProtocolSchemaOutput<typeof PluginMediaSourceAcquireInputV1Schema>;

const Rights = defineProtocolObject({
  label: NonemptyString,
  termsUrl: ExternalUrl.optional(),
}, { policy: 'closed' });
const Credit = defineProtocolUnion([
  defineProtocolObject({ text: NonemptyString, url: ExternalUrl.optional() }, { policy: 'closed' }),
  defineProtocolLiteral(null),
]);

export const PluginMediaSourceAcquireResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('link'),
    url: ExternalUrl,
    rights: Rights,
    credit: Credit,
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('bytes'),
    mediaType: defineProtocolString({ pattern: '^image/[a-zA-Z0-9!#$&^_.+-]+$(?![\\s\\S])' }),
    contentBase64: defineProtocolString({ format: 'byte', minLength: 1 }),
    rights: Rights,
    credit: Credit,
  }, { policy: 'closed' }),
  Refusal,
]);
export type PluginMediaSourceAcquireResultV1 = ProtocolSchemaOutput<typeof PluginMediaSourceAcquireResultV1Schema>;

/** The mounted picker chooses among the kinds the calling surface can place. */
export const PluginUiOpenMediaSourcePickerRequestV1Schema = defineProtocolObject({
  kinds: defineProtocolUniqueArray(MediaKind, { minItems: 1 }),
}, { policy: 'closed' });
export type PluginUiOpenMediaSourcePickerRequestV1 = ProtocolSchemaOutput<typeof PluginUiOpenMediaSourcePickerRequestV1Schema>;

export const PluginUiMediaSourcePickV1Schema = defineProtocolUnion([
  defineProtocolLiteral(null),
  defineProtocolObject({
    label: NonemptyString,
    providerId: NonemptyString,
    result: PluginMediaSourceAcquireResultV1Schema,
  }, { policy: 'closed' }),
]);
export type PluginUiMediaSourcePickV1 = ProtocolSchemaOutput<typeof PluginUiMediaSourcePickV1Schema>;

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
