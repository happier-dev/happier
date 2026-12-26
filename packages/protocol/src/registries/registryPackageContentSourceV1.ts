import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { isPortableRelativePath } from '../filesystem/portablePathSegment.js';

export const RegistryPackageContentPathV1Schema = lazyZodSchema(() => z.string().check(z.refine(isPortableRelativePath,
  'Package content must use a confined portable package-relative path')));
export const RegistryPackageContentSourceV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: z.string().check(z.minLength(1)), pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.string().check(z.minLength(1)), path: RegistryPackageContentPathV1Schema,
}));
