import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

import { SessionOrganizationPlacementV1Schema } from '../sessions/creation/sessionSpawnNewResultV1.js';
import { EmbedStyleV1Schema } from './embedStyleV1.js';

/** Presentation and listing defaults, and whether visitors may start a computer; every other authority lives in the parent grant. */
export const EmbedConfigV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  ui: z.strictObject({ attachments: z.boolean() }),
  newChat: z.nullable(z.strictObject({ enabled: z.boolean() })),
  organization: SessionOrganizationPlacementV1Schema,
  style: z.nullable(EmbedStyleV1Schema),
  /** Its visitors' messages may start a stopped cloud computer, which costs what its provider charges. Missing means no. */
  visitorsMayStartComputer: z.optional(z.boolean()),
}));
export type EmbedConfigV1 = z.infer<typeof EmbedConfigV1Schema>;
export const StoredEmbedConfigV1Schema = createStoredReadSchema(EmbedConfigV1Schema);

/** Content-free wake on the authenticated token's existing socket room. */
export const ApiTokenEmbedConfigChangedV1Schema = lazyZodSchema(() => z.strictObject({
  type: z.literal('api-token-embed-config-changed'),
}));
