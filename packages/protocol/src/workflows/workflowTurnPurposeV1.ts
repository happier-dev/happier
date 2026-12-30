import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** The declared purpose of the Workflow step owning the Session turn. */
export const WorkflowTurnPurposeV1Schema = lazyZodSchema(() => z.literal('improve_fix'));
