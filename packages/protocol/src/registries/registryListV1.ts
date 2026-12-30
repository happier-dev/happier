import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryItemSummaryV1Schema } from './registryItemsV1.js';
import { MarketplaceCatalogDiscoveryV1Schema } from '../marketplace/marketplaceIndexV1.js';
import { PluginContributionFamilyV2Schema } from '../plugins/contributions/families.js';
import { RegistrySourceStatusV1Schema, type RegistrySourceStatusV1 } from './registrySourceStatusV1.js';

export { RegistrySourceStatusV1Schema, readRegistryHttpRateLimitV1, type RegistrySourceStatusV1 } from './registrySourceStatusV1.js';

/** Selectors use the manifest owner's complete family vocabulary, including structured families. */
export const RegistryContributionFamilyV1Schema = PluginContributionFamilyV2Schema;
export type RegistryContributionFamilyV1 = z.infer<typeof RegistryContributionFamilyV1Schema>;

export const RegistryListPageV1Schema = lazyZodSchema(() => z.strictObject({
  sourceId: z.string().check(z.minLength(1)), status: RegistrySourceStatusV1Schema, items: z.array(RegistryItemSummaryV1Schema),
  nextCursor: z.nullable(z.string()), total: z.optional(z.number().check(z.int(), z.nonnegative())), machineId: z.optional(z.string().check(z.minLength(1))),
  discovery: z.optional(MarketplaceCatalogDiscoveryV1Schema),
}));
export type RegistryListPageV1 = z.infer<typeof RegistryListPageV1Schema>;
export class RegistryFetchErrorV1 extends Error {
  readonly code: Exclude<RegistrySourceStatusV1, { state: 'ok' }>['state'];
  constructor(readonly status: Exclude<RegistrySourceStatusV1, { state: 'ok' }>) {
    super(status.state); this.code = status.state;
  }
}

/** A typed refusal of one entry is that entry's answer; every other failure still ends the whole read. */
export async function settleRegistryEntryV1<T>(read: () => T | Promise<T>): Promise<T | RegistryFetchErrorV1> {
  try { return await read(); }
  catch (error) {
    if (!(error instanceof RegistryFetchErrorV1)) throw error;
    return error;
  }
}

/** In-process handoff for a configured Skill whose placement needs a Machine. */
export class RegistrySkillMachineFallbackV1 extends RegistryFetchErrorV1 {}
