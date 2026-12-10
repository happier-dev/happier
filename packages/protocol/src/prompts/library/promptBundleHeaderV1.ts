import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

const PromptBundleSchemaIdV1Schema = lazyZodSchema(() => z.enum(['skills.skill_md_v1', 'bundle.generic_v1']));
export type PromptBundleSchemaIdV1 = z.infer<typeof PromptBundleSchemaIdV1Schema>;
export { PromptBundleSchemaIdV1Schema };

export const PromptBundleArtifactHeaderV1Schema = lazyZodSchema(() => z.looseObject({
  v: z.literal(1), kind: z.literal('prompt_bundle.v2'), title: z.string().check(z.minLength(1)),
  bundleSchemaId: PromptBundleSchemaIdV1Schema,
}));
