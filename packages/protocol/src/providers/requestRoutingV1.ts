import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ProviderModelIdSchema } from './ids.js';
import { ProviderEndpointUrlSyntaxSchema } from './endpointUrlSchema.js';
import { normalizeProviderEndpointUrlSyntax } from './safety/url.js';

export const PROVIDER_REQUEST_ROUTING_FORMATS_V1 = {
  openRouter: 'openrouter-v1',
  vercel: 'vercel-v1',
} as const;

export const ProviderRequestRoutingFormatV1Schema = lazyZodSchema(() => z.enum(PROVIDER_REQUEST_ROUTING_FORMATS_V1));
export type ProviderRequestRoutingFormatV1 = z.infer<typeof ProviderRequestRoutingFormatV1Schema>;

export const ProviderRequestRoutingSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  providerOrder: z.optional(z.array(ProviderModelIdSchema)),
  providerOnly: z.optional(z.array(ProviderModelIdSchema)),
  providerIgnore: z.optional(z.array(ProviderModelIdSchema)),
  allowProviderFallbacks: z.optional(z.boolean()),
  fallbackModelIds: z.optional(z.array(ProviderModelIdSchema)),
}));
type ProviderRequestRoutingSettingsV1 = z.infer<typeof ProviderRequestRoutingSettingsV1Schema>;

export const ProviderRequestRoutingDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  format: ProviderRequestRoutingFormatV1Schema,
  baseUrl: ProviderEndpointUrlSyntaxSchema,
}));
type ProviderRequestRoutingDeclarationV1 = z.infer<typeof ProviderRequestRoutingDeclarationV1Schema>;

/** Empty preferences and an empty fallback list leave vendor routing at its defaults. */
export function readConfiguredProviderRequestRoutingV1(
  settings: ProviderRequestRoutingSettingsV1 | null | undefined,
): ProviderRequestRoutingSettingsV1 | undefined {
  if (!settings) return undefined;
  const { fallbackModelIds, ...providerPreferences } = settings;
  return fallbackModelIds?.length || Object.values(providerPreferences).some(value => value !== undefined)
    ? settings
    : undefined;
}

/** A routing format belongs to a documented endpoint and honors its supported controls. */
export function resolveProviderRequestRoutingFormatV1(
  declaration: ProviderRequestRoutingDeclarationV1 | undefined,
  normalizedUrl: string,
  settings: ProviderRequestRoutingSettingsV1,
): ProviderRequestRoutingFormatV1 | undefined {
  if (!declaration || normalizeProviderEndpointUrlSyntax(declaration.baseUrl).normalizedUrl !== normalizedUrl) return undefined;
  if (declaration.format === PROVIDER_REQUEST_ROUTING_FORMATS_V1.vercel
    && (settings.providerIgnore !== undefined || settings.allowProviderFallbacks !== undefined)) {
    return undefined;
  }
  return declaration.format;
}

const requestRoutingFormatsV1 = {
  [PROVIDER_REQUEST_ROUTING_FORMATS_V1.openRouter]: {
    format(settings: ProviderRequestRoutingSettingsV1) {
      const provider = {
        ...(settings.providerOrder !== undefined ? { order: settings.providerOrder } : {}),
        ...(settings.providerOnly !== undefined ? { only: settings.providerOnly } : {}),
        ...(settings.providerIgnore !== undefined ? { ignore: settings.providerIgnore } : {}),
        ...(settings.allowProviderFallbacks !== undefined ? { allow_fallbacks: settings.allowProviderFallbacks } : {}),
      };
      return {
        ...(Object.keys(provider).length ? { provider } : {}),
        ...(settings.fallbackModelIds?.length ? { models: settings.fallbackModelIds } : {}),
      };
    },
    readFallbackModels(body: Readonly<Record<string, unknown>>) {
      return body.models;
    },
  },
  [PROVIDER_REQUEST_ROUTING_FORMATS_V1.vercel]: {
    format(settings: ProviderRequestRoutingSettingsV1) {
      const gateway = {
        ...(settings.providerOrder !== undefined ? { order: settings.providerOrder } : {}),
        ...(settings.providerOnly !== undefined ? { only: settings.providerOnly } : {}),
        ...(settings.fallbackModelIds?.length ? { models: settings.fallbackModelIds } : {}),
      };
      return { ...(Object.keys(gateway).length ? { providerOptions: { gateway } } : {}) };
    },
    readFallbackModels(body: Readonly<Record<string, unknown>>) {
      return readRecord(readRecord(body.providerOptions)?.gateway)?.models;
    },
  },
};

/** Map admitted selected-model settings to their contribution's request body. */
export function formatProviderRequestRoutingV1(
  format: ProviderRequestRoutingFormatV1,
  input: ProviderRequestRoutingSettingsV1 | null | undefined,
) {
  const settings = readConfiguredProviderRequestRoutingV1(input);
  return settings ? requestRoutingFormatsV1[format]?.format?.(settings) : undefined;
}

const FallbackModelIdsV1Schema = lazyZodSchema(() => z.array(ProviderModelIdSchema));

/** Read candidate models before Team admission. The admitted wire spelling and order are retained. */
export function readProviderRequestFallbackModelIdsV1(body: Readonly<Record<string, unknown>>): readonly string[] | null {
  const modelIds: string[] = [];
  // Incoming requests can set either or both spellings, independently of the selected format.
  for (const format of Object.values(requestRoutingFormatsV1)) {
    const value = format.readFallbackModels(body);
    if (value === undefined) continue;
    const parsed = FallbackModelIdsV1Schema.safeParse(value);
    if (!parsed.success) return null;
    for (const id of parsed.data) modelIds.push(id);
  }
  return modelIds;
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}
