import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { CommandSuccessExitCodesV1Schema } from './commandOutputV1.js';
import { WorkflowReadingReportDeclarationV1Schema } from './workflowReportDeclarationV1.js';

export const WorkflowMachineCommandInputV1Schema = lazyZodSchema(() => z.strictObject({
  command: z.string().check(z.minLength(1), z.refine((value) => !value.includes('\0'), 'Commands cannot contain NUL')),
  stdin: z.optional(StrictJsonValueSchema),
  env: z.optional(z.record(z.string().check(z.minLength(1), z.refine((key) => !/[=\0]/u.test(key), 'Invalid environment key')),
    z.string().check(z.refine((value) => !value.includes('\0'), 'Environment values cannot contain NUL')))),
  successExitCodes: z.optional(CommandSuccessExitCodesV1Schema),
  report: z.optional(WorkflowReadingReportDeclarationV1Schema),
}));
