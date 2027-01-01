import { z } from '../zodRuntimePolicy.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from './workflowCopyV1.js';
export { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from './workflowCopyV1.js';

export const WorkflowStarterOriginV1Schema = z.literal(IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN);
export type WorkflowStarterOriginV1 = z.infer<typeof WorkflowStarterOriginV1Schema>;

export const WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 = 'previousRoundContext';
