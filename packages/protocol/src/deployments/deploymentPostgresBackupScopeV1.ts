import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** Exact archive selection and project objects omitted from provider-managed schemas. */
export const DeploymentPostgresBackupScopeV1Schema = lazyZodSchema(() => {
    const identifier = z.string().check(z.minLength(1));
    return z.strictObject({
        includedSchemas: z.array(identifier).check(z.minLength(1)),
        includedExtensions: z.array(identifier),
        excludedSchemas: z.array(z.strictObject({
            name: identifier,
            projectObjectCount: z.number().check(z.int(), z.nonnegative()),
        })),
    });
});
export type DeploymentPostgresBackupScopeV1 = z.infer<typeof DeploymentPostgresBackupScopeV1Schema>;
