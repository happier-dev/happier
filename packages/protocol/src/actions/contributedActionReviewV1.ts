import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { PluginLocalizedStringV2Schema } from '../plugins/contributions/publicTypes.js';

/**
 * The pressed contribution's own declaration, carried in an `action.invoke` review preview by the receiver that
 * can read its catalog (`prepareApprovalRequest`). Presenters name the review, its verb and the declared input
 * from it instead of the generic host Action and its raw ids.
 */
export const ContributedActionReviewV1Schema = lazyZodSchema(() =>
  z.object({
    title: z.string().check(z.minLength(1)),
    localizedTitle: z.optional(PluginLocalizedStringV2Schema),
    confirmVerb: z.optional(PluginLocalizedStringV2Schema),
    localizedConfirmVerb: z.optional(PluginLocalizedStringV2Schema),
    description: z.optional(z.string().check(z.minLength(1))),
    localizedDescription: z.optional(PluginLocalizedStringV2Schema),
    /** The declared confirmation's own question and sentence: what the press does, in the author's words. */
    confirmation: z.optional(z.object({
      title: z.optional(z.string().check(z.minLength(1))),
      body: z.optional(z.string().check(z.minLength(1))),
      localizedTitle: z.optional(PluginLocalizedStringV2Schema),
      localizedBody: z.optional(PluginLocalizedStringV2Schema),
    })),
    /** The declared danger level is destructive (or the Action irreversible): the review draws its verb so. */
    destructive: z.optional(z.literal(true)),
    fields: z.array(
      z.object({
        path: z.string().check(z.minLength(1)),
        title: z.string().check(z.minLength(1)),
        localizedTitle: z.optional(PluginLocalizedStringV2Schema),
        /** The author's words for exact string values. */
        valueLabels: z.optional(z.record(z.string(), PluginLocalizedStringV2Schema)),
        localizedValueLabels: z.optional(z.record(z.string(), PluginLocalizedStringV2Schema)),
      }),
    ),
  }),
);
export type ContributedActionReviewV1 = z.infer<
  typeof ContributedActionReviewV1Schema
>;

/** Reads the carried declaration from a review preview; `null` when the receiver could not read it. */
export function readContributedActionReviewV1(
  preview: unknown,
): ContributedActionReviewV1 | null {
  if (
    !preview ||
    typeof preview !== 'object' ||
    !('contributedAction' in preview)
  )
    return null;
  const parsed = ContributedActionReviewV1Schema.safeParse(
    preview.contributedAction,
  );
  return parsed.success ? parsed.data : null;
}
