import { z } from '../zodRuntimePolicy.js';

/** The public catalog origins a Run may disclose on the Home, including for encrypted Accounts. */
export const IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN = 'builtin:improve-through-experiments';

export const WorkflowStarterOriginV1Schema = z.literal(IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN);
export type WorkflowStarterOriginV1 = z.infer<typeof WorkflowStarterOriginV1Schema>;

export const WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 = 'previousRoundContext';
