import { lazyZodSchema } from '../lazyZodSchema.js';
import { WorkflowProjectTargetV1Schema } from '../workflows/workflowWorkspaceV1.js';
import { z } from '../zodRuntimePolicy.js';

export const ExternalActionTargetIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(256), z.refine((value) => value.trim() === value, 'target id must not have outer whitespace')));

/**
 * Target selection is transport metadata only. It never becomes Action input,
 * caller provenance, approval state, or a contributor-generation assertion.
 */
export const ExternalActionTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('machine'),
    machineId: ExternalActionTargetIdV1Schema,
    /** Optional machine-local project target, cryptographically bound as transport metadata. */
    project: z.optional(WorkflowProjectTargetV1Schema),
  }).check(z.superRefine((value, context) => {
    if (value.project && value.project.machineId !== value.machineId) {
      context.addIssue({
        code: "custom",
        path: ['project', 'machineId'],
        message: 'project target must match machineId',
      });
    }
  })),
  z.strictObject({
    kind: z.literal('session'),
    sessionId: ExternalActionTargetIdV1Schema,
  }),
]));
export type ExternalActionTargetV1 = z.infer<typeof ExternalActionTargetV1Schema>;
