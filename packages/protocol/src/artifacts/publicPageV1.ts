import { PUBLIC_PAGE_ARTIFACT_KIND_V1 } from './artifactKindV1.js';
import { WorkBoardPositionV1Schema } from '../boards/workBoardPositionV1.js';
import { WidgetGridSizeV1Schema } from '../widgets/widgetPresentationV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const PublicPageHeaderV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal(PUBLIC_PAGE_ARTIFACT_KIND_V1), v: z.literal(1), title: z.string(), description: z.optional(z.string()),
}));

const PublicPageSectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), markdown: z.string() }),
  z.strictObject({ kind: z.literal('facts'), title: z.optional(z.string()), rows: z.array(z.strictObject({
    label: z.enum(['summary', 'fact']), value: z.string(),
  })) }),
  z.strictObject({ kind: z.literal('names'), names: z.array(z.string()) }),
  z.strictObject({ kind: z.literal('layout'), boxes: z.array(z.strictObject({
    title: z.nullable(z.string()), size: WidgetGridSizeV1Schema, position: z.optional(WorkBoardPositionV1Schema),
  })) }),
]));

export const PublicPageBodyV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  of: z.enum(['board', 'role', 'launch_profile', 'prompt_bundle', 'prompt', 'memory', 'other']),
  title: z.string(),
  description: z.optional(z.string()),
  sharedAtMs: z.number().check(z.int(), z.nonnegative()),
  sections: z.array(PublicPageSectionV1Schema),
}));
export type PublicPageBodyV1 = z.infer<typeof PublicPageBodyV1Schema>;

export function readPublicPageV1(header: unknown, body: unknown): PublicPageBodyV1 | null {
  const title = PublicPageHeaderV1Schema.safeParse(header);
  if (!title.success || typeof body !== 'string') return null;
  try {
    const page = PublicPageBodyV1Schema.safeParse(JSON.parse(body));
    return page.success && page.data.title === title.data.title && page.data.description === title.data.description
      ? page.data : null;
  } catch { return null; }
}
