import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { ProviderLocalIdSchema } from '../ids.js';
import { ProviderOriginRelativePathSchema } from '../originRelativePathSchema.js';
import { ProviderModelDescriptorV1Schema } from '../../models/descriptor.js';
import { normalizeProviderPublicHeaders } from '../safety/headers.js';
import { normalizeProviderOriginRelativePathSyntax } from '../safety/url.js';

/**
 * The catalog wire formats Happier bundles an implementation for. This list
 * answers only "does the host already implement this format"; it never decides
 * whether a declared format is valid. A Provider plugin contributes its own
 * format through the `providers` contribution family, exactly like a bundled
 * Provider does.
 */
export const BUNDLED_PROVIDER_CATALOG_PARSERS_V1 = Object.freeze([
  'openai-models',
  'anthropic-models',
] as const);

export const BundledProviderCatalogParserV1Schema = lazyZodSchema(() => z.enum(
  BUNDLED_PROVIDER_CATALOG_PARSERS_V1,
));
export type BundledProviderCatalogParserV1 = z.infer<
  typeof BundledProviderCatalogParserV1Schema
>;

/**
 * An open catalog-format identifier: a bundled format, or any format a
 * currently installed Provider plugin contributes. Never narrow this to the
 * bundled set to reject an id or gate a capability.
 */
export type ProviderCatalogParserV1 =
  | BundledProviderCatalogParserV1
  | (string & {});

export const ProviderCatalogParserV1Schema:
  z.ZodMiniType<ProviderCatalogParserV1, ProviderCatalogParserV1> = ProviderLocalIdSchema;

const BUNDLED_PROVIDER_CATALOG_PARSER_IDS: ReadonlySet<string> = new Set(
  BUNDLED_PROVIDER_CATALOG_PARSERS_V1,
);

/**
 * Answers only whether the host bundles an implementation for this format.
 * A `false` result means "no bundled implementation", never "invalid format".
 */
export function isBundledProviderCatalogParserV1(
  parser: ProviderCatalogParserV1,
): parser is BundledProviderCatalogParserV1 {
  return BUNDLED_PROVIDER_CATALOG_PARSER_IDS.has(parser);
}

/**
 * Read a bundled catalog-format fact by an open format id.
 *
 * Bundled fact records are exhaustive over the bundled formats only. A
 * contributed format has no entry, so the lookup reports a typed unavailable
 * instead of borrowing another format's fact.
 */
export function readBundledProviderCatalogParserFactV1<T>(
  factsByParser: Readonly<Record<BundledProviderCatalogParserV1, T>>,
  parser: ProviderCatalogParserV1,
): T | null {
  return isBundledProviderCatalogParserV1(parser) ? factsByParser[parser] : null;
}

const originCatalogProbeFields = () => ({
  endpointTemplateId: ProviderLocalIdSchema,
  path: ProviderOriginRelativePathSchema,
  parser: ProviderCatalogParserV1Schema,
  /**
   * Declares that this probe's catalog format reports per-model load state.
   * The declaring Provider owns this fact independently of parser identity.
   */
  reportsModelLoadState: z.optional(z.boolean()),
});
export const ProviderPrimaryCatalogProbeV1Schema = lazyZodSchema(() => z.strictObject(originCatalogProbeFields()));
const resolvedCatalogProbeFields = () => ({
  ...originCatalogProbeFields(),
  /** Append models after a successful primary probe on the same endpoint. */
  supplemental: z.optional(z.literal(true)),
});
export const ProviderCatalogProbeV1Schema = lazyZodSchema(() => z.strictObject(resolvedCatalogProbeFields()));
export type ProviderCatalogProbeV1 = z.infer<typeof ProviderCatalogProbeV1Schema>;

const CatalogPublicHeaderPathSchema = lazyZodSchema(() => z.strictObject({
  header: z.pipe(z.string(), z.transform((value, ctx) => {
    try {
      return Object.keys(normalizeProviderPublicHeaders({ [value]: '' }))[0]!;
    } catch (error) {
      ctx.issues.push({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid public header name', input: value });
      return z.NEVER;
    }
  })),
  prefix: ProviderOriginRelativePathSchema,
  suffix: ProviderOriginRelativePathSchema,
}).check(z.superRefine(({ prefix, suffix }, ctx) => {
  if (prefix.includes('?') || suffix.includes('?')) {
    ctx.addIssue({ code: 'custom', message: 'The header-scoped catalog path must consist of path segments' });
  }
})));

export const ProviderContributedCatalogProbeV1Schema = lazyZodSchema(() => z.strictObject({
  ...resolvedCatalogProbeFields(),
  /** Resolve the declared suffix beside an external endpoint's final path segment. */
  pathBase: z.optional(z.literal('endpoint-parent')),
  /** Substitute an admitted public header as one path segment. The default path applies only when absent. */
  pathWhenPublicHeader: z.optional(CatalogPublicHeaderPathSchema),
}));
export type ProviderContributedCatalogProbeV1 = z.infer<typeof ProviderContributedCatalogProbeV1Schema>;

export function providerCatalogProbeRequiresExternalEndpointV1(probe: ProviderContributedCatalogProbeV1): boolean {
  return probe.pathBase !== undefined || probe.pathWhenPublicHeader !== undefined || probe.supplemental === true;
}

/** Materialize an external probe path before authorizing or fingerprinting its request. */
export function resolveProviderCatalogProbePathV1(
  probe: ProviderContributedCatalogProbeV1,
  endpointUrl: string,
  publicHeaders: Readonly<Record<string, string>> = {},
): string | null {
  const scopedPath = probe.pathWhenPublicHeader;
  if (scopedPath && Object.hasOwn(publicHeaders, scopedPath.header)) {
    const segment = publicHeaders[scopedPath.header]!;
    if (segment === '' || segment === '.' || segment === '..') return null;
    try {
      const path = `${scopedPath.prefix.replace(/\/$/u, '')}/${encodeURIComponent(segment)}${scopedPath.suffix}`;
      return normalizeProviderOriginRelativePathSyntax(path);
    } catch {
      return null;
    }
  }
  if (probe.pathBase === undefined) return probe.path;
  const { pathname } = new URL(endpointUrl);
  const endpointPath = pathname.replace(/\/$/u, '');
  return ProviderOriginRelativePathSchema.parse(endpointPath.slice(0, endpointPath.lastIndexOf('/')) + probe.path);
}

/**
 * Stable semantic identity for a Provider's dynamic catalog source. This is
 * intentionally declaration-owned: it changes when the source registry or
 * generated adapter can produce different model rows, not on process restart,
 * credential refresh, or plugin reload.
 */
export const ProviderCatalogSourceRegistryVersionV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export type ProviderCatalogSourceRegistryVersionV1 = z.infer<
  typeof ProviderCatalogSourceRegistryVersionV1Schema
>;

/**
 * Canonical owner for "does this catalog probe report model load state".
 * Only an explicit declaration reports load state; an absent fact stays false.
 */
export function providerCatalogProbeReportsModelLoadStateV1(
  probe: Readonly<{ parser: ProviderCatalogParserV1; reportsModelLoadState?: boolean }>,
): boolean {
  return probe.reportsModelLoadState === true;
}

export const ProviderCatalogMembershipPolicyV1Schema = lazyZodSchema(() => z.enum([
  'augment',
  'probe-authoritative',
]));
export type ProviderCatalogMembershipPolicyV1 = z.infer<
  typeof ProviderCatalogMembershipPolicyV1Schema
>;

const ManualCatalogSchema = lazyZodSchema(() => z.strictObject({
  source: z.literal('manual'),
  manualModelPolicy: z.literal('allowed'),
}));
const StaticCatalogSchema = lazyZodSchema(() => z.strictObject({
  source: z.literal('static'),
  manualModelPolicy: z.enum(['allowed', 'catalog-only']),
  staticModels: z.array(ProviderModelDescriptorV1Schema).check(z.minLength(1)),
}));
const ProbeCatalogSchema = lazyZodSchema(() => z.strictObject({
  source: z.literal('probe'),
  manualModelPolicy: z.enum(['allowed', 'catalog-only']),
  probes: z.array(ProviderContributedCatalogProbeV1Schema).check(z.minLength(1)),
  sourceRegistryVersion: z.optional(ProviderCatalogSourceRegistryVersionV1Schema),
}));
const StaticProbeCatalogSchema = lazyZodSchema(() => z.strictObject({
  source: z.literal('static+probe'),
  manualModelPolicy: z.enum(['allowed', 'catalog-only']),
  membershipPolicy: z.optional(ProviderCatalogMembershipPolicyV1Schema),
  staticModels: z.array(ProviderModelDescriptorV1Schema).check(z.minLength(1)),
  probes: z.array(ProviderContributedCatalogProbeV1Schema).check(z.minLength(1)),
  sourceRegistryVersion: z.optional(ProviderCatalogSourceRegistryVersionV1Schema),
}));

export const ProviderCatalogDeclarationV1Schema = lazyZodSchema(() => z.discriminatedUnion('source', [
  ManualCatalogSchema,
  StaticCatalogSchema,
  ProbeCatalogSchema,
  StaticProbeCatalogSchema,
]).check(z.superRefine((value, ctx) => {
  if ('probes' in value) {
    const primaryEndpoints = new Set(value.probes.filter(probe => !probe.supplemental).map(probe => probe.endpointTemplateId));
    value.probes.forEach((probe, index) => {
      if (probe.supplemental && !primaryEndpoints.has(probe.endpointTemplateId)) {
        ctx.addIssue({ code: 'custom', path: ['probes', index], message: 'Supplemental catalog reads require a primary probe on the same endpoint' });
      }
    });
  }
  const models = 'staticModels' in value ? value.staticModels : [];
  const ids = new Set<string>();
  models.forEach((model, index) => {
    if (ids.has(model.id)) ctx.addIssue({ code: 'custom', path: ['staticModels', index, 'id'], message: 'Duplicate static model id' });
    ids.add(model.id);
  });
})));
export type ProviderCatalogDeclarationV1 = z.infer<typeof ProviderCatalogDeclarationV1Schema>;
