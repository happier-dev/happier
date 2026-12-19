import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ProviderModelIdSchema } from './ids.js';
import { ProviderEndpointUrlSyntaxSchema } from './endpointUrlSchema.js';
import { normalizeProviderEndpointUrlSyntax } from './safety/url.js';

export const ProviderRequestRoutingFormatV1Schema = lazyZodSchema(() => z.enum(['openrouter-v1', 'vercel-v1']));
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
  if (declaration.format === 'vercel-v1' && (settings.providerIgnore !== undefined || settings.allowProviderFallbacks !== undefined)) {
    return undefined;
  }
  return declaration.format;
}

/** Map admitted selected-model settings to their contribution's request body. */
export function formatProviderRequestRoutingV1(
  format: ProviderRequestRoutingFormatV1,
  input: ProviderRequestRoutingSettingsV1 | null | undefined,
) {
  const settings = readConfiguredProviderRequestRoutingV1(input);
  if (!settings) return undefined;
  switch (format) {
    case 'openrouter-v1': {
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
    }
    case 'vercel-v1': {
      const gateway = {
        ...(settings.providerOrder !== undefined ? { order: settings.providerOrder } : {}),
        ...(settings.providerOnly !== undefined ? { only: settings.providerOnly } : {}),
        ...(settings.fallbackModelIds?.length ? { models: settings.fallbackModelIds } : {}),
      };
      return { ...(Object.keys(gateway).length ? { providerOptions: { gateway } } : {}) };
    }
  }
}

const FallbackModelIdsV1Schema = lazyZodSchema(() => z.array(ProviderModelIdSchema));

/** Read candidate models before Team admission. The admitted wire spelling and order are retained. */
export function readProviderRequestFallbackModelIdsV1(body: Readonly<Record<string, unknown>>): readonly string[] | null {
  const providerOptions = readRecord(body.providerOptions);
  const gateway = readRecord(providerOptions?.gateway);
  const modelLists = [body.models, gateway?.models];
  const modelIds: string[] = [];
  for (const value of modelLists) {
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
