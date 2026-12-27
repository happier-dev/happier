import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { RoleOverrideV1Schema } from '../prompts/roles/rolesV1.js';

export const WorkflowRoleOverridesV1Schema = lazyZodSchema(() => z.array(RoleOverrideV1Schema).check(z.superRefine((overrides, context) => {
  const seen = new Set<string>();
  overrides.forEach((override, index) => {
    if (seen.has(override.roleId)) context.addIssue({
      code: 'custom', path: [index, 'roleId'], message: 'Workflow role overrides must be unique by role id',
    });
    seen.add(override.roleId);
  });
})));
export type WorkflowRoleOverridesV1 = z.infer<typeof WorkflowRoleOverridesV1Schema>;
