import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

const profileUrl = lazyZodSchema(() => z.pipe(
  z.string().check(z.trim()),
  z.pipe(
    z.url().check(z.refine((value) => {
      try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash;
      } catch { return false; }
    })),
    z.transform((value) => value.replace(/\/+$/u, '')),
  ),
));

export const BuildDefaultProfileAccountServiceFieldSchema = lazyZodSchema(() => z.strictObject({
  url: profileUrl,
  locked: z.optional(z.boolean()),
}));
export const BuildDefaultProfileHomeFieldSchema = lazyZodSchema(() => z.strictObject({
  url: profileUrl,
  webappUrl: z.optional(profileUrl),
  locked: z.optional(z.boolean()),
}));
export const BuildDefaultProfilePersonalHomeFieldSchema = lazyZodSchema(() => z.strictObject({
  value: z.enum(['auto', 'offer', 'off']),
  locked: z.optional(z.boolean()),
}));

/** Shared field definitions for baked topology defaults and organization policy. */
export const BuildDefaultProfileFields = {
  accountService: z.optional(BuildDefaultProfileAccountServiceFieldSchema),
  home: z.optional(BuildDefaultProfileHomeFieldSchema),
  personalHome: z.optional(BuildDefaultProfilePersonalHomeFieldSchema),
};
export const BuildDefaultProfileSchema = lazyZodSchema(() => z.strictObject(BuildDefaultProfileFields));
export type BuildDefaultProfile = Readonly<z.infer<typeof BuildDefaultProfileSchema>>;
